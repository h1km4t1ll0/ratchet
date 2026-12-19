// One client at a time, one disposable filesystem. The engine is the sole
// authority on the meaning and permissions of any output from a script.
package main

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"strings"
	"time"
	"unicode/utf8"
)

// AnTT reads its own ELF build ID here to identify compatible proof artifacts.
// Inside the compiler chroot this is the pinned binary, with no procfs mount.
const compiler = "/proc/self/exe"
const work = "/jail/work/"
const libraries = "core,os,access,heap,global,alloc,std"
const proofTimeout = 4 * time.Minute

type diagnostic []byte

func (d *diagnostic) Write(p []byte) (int, error) {
	*d = append(*d, p[:min(len(p), 4096-len(*d))]...)
	return len(p), nil
}

func clean() error {
	entries, err := os.ReadDir(work)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if err := os.RemoveAll(work + entry.Name()); err != nil {
			return err
		}
	}
	return nil
}

// Each step starts a fresh, jailed compiler. Only the verdict can produce bin.
// The library order, proof inputs and auto tactic match scripts/verify-engine.
func verify(ctx context.Context, roots []string) error {
	common := []string{"--crate-name", "job", "--library-crates", libraries,
		"--logic-hashes", "/proof/logic.hashes", "--checked-logic", "/proof/bazel/checked_linux_logic"}
	common = append(common, roots...)
	theorem := append([]string{"--output", "/work/job.theorem", "--untracked",
		"--interface", "/proof/core.rti", "--codegen-interface", "/proof/core.rtc",
		"--interface", "/proof/std.rti", "--codegen-interface", "/proof/std.rtc",
		"--antt", "Lib.antt=/proof/Lib.antt"}, common...)
	verdict := append([]string{"--output", "/work/bin"}, common...)
	for _, name := range strings.Split(libraries, ",") {
		base := "/proof/library/" + name + "/" + name
		theorem = append(theorem, "--contracts", base+".contracts")
		verdict = append(verdict, base+".theorem")
	}
	if err := compileStep(ctx, "theorem", append(theorem, "/work/main.rt")); err != nil {
		return err
	}
	return compileStep(ctx, "verdict", append(verdict, "/work/job.theorem"))
}

func compileStep(ctx context.Context, step string, args []string) error {
	cmd := exec.CommandContext(ctx, "/runner", append([]string{compiler, step}, args...)...)
	var d diagnostic
	cmd.Stderr = &d
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return fmt.Errorf("rattle build: %s time limit", step)
		}
		return fmt.Errorf("rattle build: %s (%w) %s", step, err, strings.TrimSpace(string(d)))
	}
	return nil
}

// One process pins the SDK and read-only proof kit. Cache only verdict output,
// keyed by the complete wrapper and source. Runtime input stays on stdin.
type builder struct {
	sdk    []byte
	roots  []string
	images map[string][]byte
}

func (b *builder) compile(src string) ([]byte, error) {
	if image, ok := b.images[src]; ok {
		return image, nil
	}
	if err := os.WriteFile(work+"main.rt", []byte(src), 0400); err != nil {
		return nil, err
	}
	if err := os.WriteFile(work+"hex.rt", b.sdk, 0400); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), proofTimeout)
	defer cancel()
	if err := verify(ctx, b.roots); err != nil {
		return nil, err
	}
	image, err := os.ReadFile(work + "bin")
	if err != nil {
		return nil, err
	}
	if len(image) == 0 {
		return nil, fmt.Errorf("rattle build: verdict produced an empty executable")
	}
	// Never launch the compiler output directly. Only install the verified bytes on a run request.
	if err := clean(); err != nil {
		return nil, err
	}
	if len(image) < 512<<10 {
		if len(b.images) >= 64 {
			clear(b.images)
		}
		b.images[src] = image
	}
	return image, nil
}

func run(client *bufio.Reader, out *json.Encoder) error {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "/runner", "/bin")
	var d diagnostic
	cmd.Stderr = &d
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	done := false
	defer func() {
		if !done {
			cancel()
			_ = cmd.Wait()
		}
	}()
	scan := bufio.NewScanner(stdout)
	scan.Buffer(make([]byte, 4096), 256<<10)
	total := 0
	for n := 0; scan.Scan(); n++ {
		line := scan.Text()
		total += len(line)
		if n >= 1024 || total > 256<<10 || !utf8.ValidString(line) {
			return fmt.Errorf("invalid or excessive output")
		}
		if err := out.Encode(map[string]string{"line": line}); err != nil {
			return err
		}
		if strings.HasPrefix(line, "@hex\t") {
			answer, err := client.ReadSlice('\n')
			if err != nil {
				return err
			}
			if _, err := stdin.Write(answer); err != nil {
				return err
			}
		}
	}
	if err := scan.Err(); err != nil {
		return err
	}
	err = cmd.Wait()
	done = true
	if ctx.Err() != nil {
		return fmt.Errorf("time limit")
	}
	if err != nil {
		return fmt.Errorf("%w %s", err, strings.TrimSpace(string(d)))
	}
	return nil
}

func (b *builder) serve(c net.Conn) {
	defer c.Close()
	if err := c.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
		return
	}
	in := bufio.NewReaderSize(c, 512<<10)
	data, err := in.ReadSlice('\n')
	var request struct {
		Source   string
		Mode     string
		Reviewed *string
	}
	if err != nil || json.Unmarshal(data, &request) != nil || len(request.Source) > 20000 ||
		(request.Mode != "verify" && request.Mode != "run") {
		return
	}
	if err := c.SetDeadline(time.Now().Add(proofTimeout + 5*time.Second)); err != nil {
		return
	}
	defer func() { check(clean()) }()
	check(clean())
	out := json.NewEncoder(c)
	out.SetEscapeHTML(false)
	image, err := b.compile(request.Source)
	if err != nil {
		_ = out.Encode(map[string]string{"build": err.Error()})
		return
	}
	// Only the runner writes the first frame. Program stdout is always a "line" frame.
	receipt := map[string]string{"verdict": "passed", "sha256": fmt.Sprintf("%x", sha256.Sum256(image))}
	if out.Encode(receipt) != nil || request.Mode == "verify" {
		return
	}
	// Keep the actual verdict visible to the engine on a mismatch, but
	// never install or launch bytes that differ from the reviewed preview.
	if request.Reviewed != nil && *request.Reviewed != receipt["sha256"] {
		return
	}
	if err := os.WriteFile(work+"bin", image, 0500); err != nil {
		_ = out.Encode(map[string]string{"error": err.Error()})
		return
	}
	if err := c.SetDeadline(time.Now().Add(9 * time.Second)); err != nil {
		return
	}
	if err := run(in, out); err != nil {
		_ = out.Encode(map[string]string{"error": err.Error()})
		return
	}
	_, _ = io.WriteString(c, "{\"done\":true}\n")
}

func main() {
	if len(os.Args) > 1 {
		launch(os.Args[1:])
		return
	}
	sdk, err := os.ReadFile("/hex.rt")
	check(err)
	roots, err := os.ReadFile("/jail/proof/roots")
	check(err)
	b := builder{sdk: sdk, roots: strings.Fields(string(roots)), images: make(map[string][]byte)}
	address := os.Getenv("RUNNER_LISTEN")
	if address == "" {
		address = ":7881"
	}
	listener, err := net.Listen("tcp", address)
	check(err)
	for {
		c, err := listener.Accept()
		check(err)
		b.serve(c)
	}
}
