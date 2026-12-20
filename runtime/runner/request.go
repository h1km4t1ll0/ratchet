package main

import (
	"bytes"
	"encoding/json"
	"io"
	"unicode/utf8"
)

type programRequest struct {
	Source   string
	Mode     string
	Reviewed *string
}

// The engine sends exactly one object per frame. Struct unmarshaling folds
// key case and lets later values overwrite earlier ones. In particular, a
// null reviewed field must never be treated like an omitted review pin.
func decodeRequest(frame []byte) (programRequest, bool) {
	var req programRequest
	if !utf8.Valid(frame) {
		return req, false
	}
	dec := json.NewDecoder(bytes.NewReader(frame))
	if open, err := dec.Token(); err != nil || open != json.Delim('{') {
		return req, false
	}
	for dec.More() {
		key, err := dec.Token()
		if err != nil {
			return programRequest{}, false
		}
		token, err := dec.Token()
		value, ok := token.(string)
		if err != nil || !ok {
			return programRequest{}, false
		}
		switch key {
		case "source":
			if req.Source != "" || value == "" || len(value) > 20000 {
				return programRequest{}, false
			}
			req.Source = value
		case "mode":
			if req.Mode != "" || (value != "verify" && value != "run") {
				return programRequest{}, false
			}
			req.Mode = value
		case "reviewed":
			if req.Reviewed != nil {
				return programRequest{}, false
			}
			// Even an empty string is a supplied pin. It cannot match a digest.
			req.Reviewed = &value
		default:
			return programRequest{}, false
		}
	}
	if end, err := dec.Token(); err != nil || end != json.Delim('}') || req.Source == "" || req.Mode == "" {
		return programRequest{}, false
	}
	if _, err := dec.Token(); err != io.EOF {
		return programRequest{}, false
	}
	return req, true
}
