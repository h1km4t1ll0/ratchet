// The compiler and the ELF each start in a fresh process. Only this launcher
// needs OS-specific calls unavailable in Rattle's standard library.
package main

import (
	"fmt"
	"os"
	"runtime"
	"syscall"
	"unsafe"
)

func check(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(125)
	}
}
func call(n, a, b, c uintptr) uintptr {
	r, _, errno := syscall.Syscall(n, a, b, c)
	if errno != 0 {
		check(fmt.Errorf("sandbox syscall %d: %w", n, errno))
	}
	return r
}

func restrictCalls(build bool) {
	// Native supervisor, including on Apple Silicon. Check the kernel ABI before
	// inspecting syscall numbers. Default EPERM, no network or new processes.
	arch := uint32(0xc000003e)
	if runtime.GOARCH == "arm64" {
		arch = 0xc00000b7
	}
	const allow, deny = 0x7fff0000, 0x50001
	f := []syscall.SockFilter{
		{Code: 32, K: 4}, {Code: 21, K: arch, Jt: 1}, {Code: 6, K: 0x80000000},
		{Code: 32, K: 0},
		// Permit clone only for threads. ENOSYS makes libc fall back to clone.
		{Code: 21, K: 435, Jf: 1}, {Code: 6, K: 0x50026},
		{Code: 21, K: syscall.SYS_CLONE, Jf: 4}, {Code: 32, K: 16},
		{Code: 69, K: syscall.CLONE_THREAD, Jf: 1}, {Code: 6, K: allow}, {Code: 6, K: deny},
	}
	// Do not let a child modify another process's resource limits.
	f = append(f, syscall.SockFilter{Code: 21, K: syscall.SYS_PRLIMIT64, Jf: 4},
		syscall.SockFilter{Code: 32, K: 16}, syscall.SockFilter{Code: 21, K: 0, Jf: 1},
		syscall.SockFilter{Code: 6, K: allow}, syscall.SockFilter{Code: 6, K: deny})
	if !build {
		// Only allow read-only opens in the disposable executable directory.
		for _, open := range []struct{ number, flags uint32 }{{syscall.SYS_OPENAT, 32}, {2, 24}} {
			if runtime.GOARCH == "arm64" && open.number == 2 {
				continue
			}
			f = append(f, syscall.SockFilter{Code: 21, K: open.number, Jf: 4},
				syscall.SockFilter{Code: 32, K: open.flags},
				syscall.SockFilter{Code: 69, K: syscall.O_WRONLY | syscall.O_RDWR | syscall.O_CREAT | syscall.O_TRUNC, Jf: 1},
				syscall.SockFilter{Code: 6, K: deny}, syscall.SockFilter{Code: 6, K: allow})
		}
	}
	for _, n := range []uint32{
		syscall.SYS_EXECVE, syscall.SYS_EXIT, syscall.SYS_EXIT_GROUP,
		syscall.SYS_READ, syscall.SYS_WRITE, syscall.SYS_READV, syscall.SYS_WRITEV,
		syscall.SYS_PREAD64, syscall.SYS_PWRITE64, syscall.SYS_OPENAT, syscall.SYS_CLOSE,
		syscall.SYS_FSTAT, syscall.SYS_FCNTL, syscall.SYS_LSEEK, syscall.SYS_GETDENTS64,
		syscall.SYS_READLINKAT, syscall.SYS_GETCWD, syscall.SYS_IOCTL,
		syscall.SYS_MMAP, syscall.SYS_MPROTECT, syscall.SYS_MUNMAP, syscall.SYS_MADVISE,
		syscall.SYS_MREMAP, syscall.SYS_BRK, syscall.SYS_FUTEX, syscall.SYS_SCHED_YIELD,
		syscall.SYS_SCHED_GETAFFINITY, syscall.SYS_GETPID, syscall.SYS_GETTID,
		syscall.SYS_GETUID, syscall.SYS_GETEUID, syscall.SYS_GETGID, syscall.SYS_GETEGID,
		syscall.SYS_SET_TID_ADDRESS, syscall.SYS_SET_ROBUST_LIST,
		syscall.SYS_CLOCK_GETTIME, syscall.SYS_NANOSLEEP, syscall.SYS_UNAME,
		syscall.SYS_RT_SIGACTION, syscall.SYS_RT_SIGPROCMASK, syscall.SYS_RT_SIGRETURN,
		syscall.SYS_SIGALTSTACK, syscall.SYS_RT_SIGSUSPEND, syscall.SYS_GETTIMEOFDAY,
		syscall.SYS_PRCTL, syscall.SYS_GETRUSAGE, syscall.SYS_PPOLL,
	} {
		f = append(f, syscall.SockFilter{Code: 21, K: n, Jf: 1}, syscall.SockFilter{Code: 6, K: allow})
	}
	// Legacy stat, poll, access, readlink, arch_prctl, newfstatat, getrandom, statx, rseq.
	extra := []uint32{2, 4, 5, 6, 7, 21, 89, 158, 262, 318, 332, 334}
	renameat2 := uint32(316)
	if runtime.GOARCH == "arm64" {
		extra = []uint32{79, 278, 291, 293}
		renameat2 = 276
	}
	if build {
		// AnTT creates per-step caches under /work. All other mounts are read-only.
		extra = append(extra, renameat2, syscall.SYS_UNLINKAT, syscall.SYS_MKDIRAT, syscall.SYS_RENAMEAT)
		if runtime.GOARCH == "amd64" {
			extra = append(extra, 83, 82, 87) // mkdir, rename, unlink
		}
	}
	for _, n := range extra {
		f = append(f, syscall.SockFilter{Code: 21, K: n, Jf: 1}, syscall.SockFilter{Code: 6, K: allow})
	}
	f = append(f, syscall.SockFilter{Code: 6, K: deny})
	prog := syscall.SockFprog{Len: uint16(len(f)), Filter: &f[0]}
	call(syscall.SYS_PRCTL, 22, 2, uintptr(unsafe.Pointer(&prog)))
	runtime.KeepAlive(f)
}

func launch(args []string) {
	runtime.LockOSThread()
	build := args[0] == compiler
	limit, fileSize := uint64(3), uint64(8<<20)
	if build {
		limit, fileSize = 240, 128<<20
	}
	check(syscall.Setrlimit(syscall.RLIMIT_CPU, &syscall.Rlimit{Cur: limit, Max: limit}))
	check(syscall.Setrlimit(syscall.RLIMIT_FSIZE, &syscall.Rlimit{Cur: fileSize, Max: fileSize}))
	call(syscall.SYS_PRCTL, 38, 1, 0) // no_new_privs
	root := "/jail/work"
	if build {
		root = "/jail"
	}
	check(syscall.Chroot(root))
	check(syscall.Chdir("/"))
	header := [2]uint32{0x20080522, 0}
	data := [6]uint32{}
	call(syscall.SYS_CAPSET, uintptr(unsafe.Pointer(&header[0])), uintptr(unsafe.Pointer(&data[0])), 0)
	restrictCalls(build)
	check(syscall.Exec(args[0], args, []string{}))
}
