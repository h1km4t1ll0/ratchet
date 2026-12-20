package main

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestRequestKeepsExactFields(t *testing.T) {
	for _, test := range []struct {
		frame, source, mode string
		pinned              bool
		digest              string
	}{
		{`{"mode":"verify","source":"a\n\u96ea"}`, "a\n雪", "verify", false, ""},
		{`{"source":"first","mode":"run"}` + "\n", "first", "run", false, ""},
		{`{"reviewed":"prior","mode":"run","source":"second"}`, "second", "run", true, "prior"},
		{`{"source":"x","mode":"run","reviewed":""}`, "x", "run", true, ""},
	} {
		req, ok := decodeRequest([]byte(test.frame))
		if !ok || req.Source != test.source || req.Mode != test.mode ||
			(req.Reviewed != nil) != test.pinned || test.pinned && *req.Reviewed != test.digest {
			t.Errorf("unexpected request for %s: %+v (%v)", test.frame, req, ok)
		}
	}
}

func TestRequestRejectsAmbiguity(t *testing.T) {
	for _, frame := range []string{
		`{"source":"a","mode":"verify","mode":"run"}`,
		`{"source":"a","source":"b","mode":"run"}`,
		`{"source":"","source":"a","mode":"run"}`,
		`{"source":"a","mode":"run","reviewed":"x","reviewed":null}`,
		`{"source":"a","mode":"run","reviewed":"","reviewed":"x"}`,
		`{"source":"a","mode":"run","reviewed":"x","revie\u0077ed":"x"}`,
		`{"source":"a","mode":"run","reviewed":null}`,
		`{"source":"a","mode":"run","reviewed":{}}`,
		`{"source":"a","mode":"run","Reviewed":"x"}`,
		`{"source":"a","Mode":"run"}`,
		`{"source":"a","mode":"run","proof":"x"}`,
		`{"source":"a","mode":"build"}`,
		`{"source":"a","mode":"run"}{}`,
		`{"source":"a","mode":"run"}null`,
		`{"source":"a","mode":"run",}`,
		`{"source":"a","mode":"run"`,
		`{"source":"a"}`, `{"mode":"verify"}`, `{"mode":"run","source":""}`,
		`{"source":"` + "\xff" + `","mode":"run"}`, `[]`, `{"source":`, `{"`, ``,
	} {
		if _, ok := decodeRequest([]byte(frame)); ok {
			t.Errorf("accepted ambiguous or incomplete frame %q", frame)
		}
	}
}

func TestDecodedSourceByteLimit(t *testing.T) {
	for _, suffix := range []string{"", "x"} {
		text := strings.Repeat("é", 10000) + suffix
		frame, err := json.Marshal(map[string]string{"source": text, "mode": "run"})
		if err != nil {
			t.Fatal(err)
		}
		req, ok := decodeRequest(frame)
		if ok != (suffix == "") || ok && req.Source != text {
			t.Errorf("unexpected result for %d bytes", len(text))
		}
	}
}
