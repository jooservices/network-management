package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/golang/snappy"
)

// decoded is the content of a WriteRequest as the test reads it back.
type decoded struct {
	labels    [][2]string
	value     float64
	timestamp uint64
}

func readVarint(t *testing.T, b []byte) (uint64, []byte) {
	t.Helper()
	v, n := binary.Uvarint(b)
	if n <= 0 {
		t.Fatal("bad varint")
	}
	return v, b[n:]
}

// field returns the next field of a message: its number, wire type and payload.
func field(t *testing.T, b []byte) (num int, wire int, payload []byte, rest []byte) {
	t.Helper()
	k, rest := readVarint(t, b)
	num, wire = int(k>>3), int(k&7)
	switch wire {
	case 0:
		var v uint64
		v, rest = readVarint(t, rest)
		return num, wire, binary.AppendUvarint(nil, v), rest
	case 1:
		return num, wire, rest[:8], rest[8:]
	case 2:
		var n uint64
		n, rest = readVarint(t, rest)
		return num, wire, rest[:n], rest[n:]
	}
	t.Fatalf("unexpected wire type %d", wire)
	return
}

func decode(t *testing.T, raw []byte) decoded {
	t.Helper()
	var d decoded
	_, _, series, rest := field(t, raw)
	if len(rest) != 0 {
		t.Fatal("one time series expected")
	}
	for len(series) > 0 {
		num, _, payload, next := field(t, series)
		series = next
		if num == 1 {
			var name, value string
			for len(payload) > 0 {
				n, _, p, r := field(t, payload)
				payload = r
				if n == 1 {
					name = string(p)
				} else {
					value = string(p)
				}
			}
			d.labels = append(d.labels, [2]string{name, value})
			continue
		}
		for len(payload) > 0 {
			n, _, p, r := field(t, payload)
			payload = r
			if n == 1 {
				d.value = math.Float64frombits(binary.LittleEndian.Uint64(p))
			} else {
				d.timestamp, _ = binary.Uvarint(p)
			}
		}
	}
	return d
}

func TestEncodeSortsTheLabelsAndCarriesTheSample(t *testing.T) {
	raw := encodeWriteRequest([]label{{"zone", "lab"}, {"__name__", "m"}, {"node_id", "n1"}}, 1.5, 1_700_000_000_123)
	d := decode(t, raw)
	want := [][2]string{{"__name__", "m"}, {"node_id", "n1"}, {"zone", "lab"}}
	if len(d.labels) != 3 || d.labels[0] != want[0] || d.labels[1] != want[1] || d.labels[2] != want[2] {
		t.Fatalf("labels must be sorted by name: %v", d.labels)
	}
	if d.value != 1.5 || d.timestamp != 1_700_000_000_123 {
		t.Fatalf("sample: %+v", d)
	}
}

// remote is a fake endpoint that accepts remote-write requests and answers instant queries after a number of empty polls.
type remote struct {
	srv         *httptest.Server
	writes      atomic.Int32
	queries     atomic.Int32
	got         decoded
	headers     http.Header
	user, pass  string
	writeStatus int
	emptyPolls  int32
	queryStatus int
	queryBody   string
}

func newRemote(t *testing.T) *remote {
	t.Helper()
	r := &remote{writeStatus: http.StatusNoContent, queryStatus: http.StatusOK}
	r.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		r.user, r.pass, _ = req.BasicAuth()
		switch {
		case req.Method == http.MethodPost && req.URL.Path == "/api/v1/write":
			r.writes.Add(1)
			r.headers = req.Header.Clone()
			body, _ := io.ReadAll(req.Body)
			plain, err := snappy.Decode(nil, body)
			if err != nil {
				t.Errorf("the body must be a snappy block: %v", err)
			} else {
				r.got = decode(t, plain)
			}
			w.WriteHeader(r.writeStatus)
		case req.URL.Path == "/api/v1/query":
			n := r.queries.Add(1)
			w.WriteHeader(r.queryStatus)
			switch {
			case r.queryBody != "":
				_, _ = io.WriteString(w, r.queryBody)
			case n <= r.emptyPolls:
				_, _ = io.WriteString(w, `{"status":"success","data":{"resultType":"vector","result":[]}}`)
			default:
				_, _ = io.WriteString(w, `{"status":"success","data":{"resultType":"vector","result":[{"metric":{},"value":[1.7e9,"42"]}]}}`)
			}
		default:
			http.NotFound(w, req)
		}
	}))
	t.Cleanup(r.srv.Close)
	return r
}

func args(r *remote, extra ...string) []string {
	return append([]string{"-write-url", r.srv.URL + "/api/v1/write", "-query-url", r.srv.URL, "-wait", "2s"}, extra...)
}

func TestRunPushesOneSeriesAndReadsItBack(t *testing.T) {
	r := newRemote(t)
	r.emptyPolls = 2
	var out bytes.Buffer
	if err := run(context.Background(), args(r, "-user", "root", "-password-env", "SPIKE_PASSWORD"), &out, func(string) string { return "s3cret" }); err != nil {
		t.Fatal(err)
	}
	s := out.String()
	if !strings.Contains(s, "write    status=204") || !strings.Contains(s, "readback value=42") || !strings.Contains(s, "polls=3") {
		t.Fatalf("output:\n%s", s)
	}
	if r.headers.Get("Content-Encoding") != "snappy" || r.headers.Get("X-Prometheus-Remote-Write-Version") != "0.1.0" ||
		r.headers.Get("Content-Type") != "application/x-protobuf" {
		t.Fatalf("remote-write headers: %v", r.headers)
	}
	if r.user != "root" || r.pass != "s3cret" {
		t.Fatalf("basic authentication was not sent: %q %q", r.user, r.pass)
	}
	if r.got.value != 42 || len(r.got.labels) != 8 || r.got.labels[0][0] != "__name__" {
		t.Fatalf("the series that was sent: %+v", r.got)
	}
	if strings.Contains(s, "s3cret") {
		t.Fatal("the password must never be printed")
	}
}

func TestRunReportsFailures(t *testing.T) {
	ctx := context.Background()
	t.Run("the endpoint refuses the write", func(t *testing.T) {
		r := newRemote(t)
		r.writeStatus = http.StatusBadRequest
		if err := run(ctx, args(r), io.Discard, func(string) string { return "" }); err == nil || !strings.Contains(err.Error(), "400") {
			t.Fatalf("want the status in the error: %v", err)
		}
	})
	t.Run("nothing listens", func(t *testing.T) {
		r := newRemote(t)
		a := args(r)
		r.srv.Close()
		if err := run(ctx, a, io.Discard, func(string) string { return "" }); err == nil || !strings.Contains(err.Error(), "write") {
			t.Fatalf("%v", err)
		}
	})
	t.Run("the query API answers an error", func(t *testing.T) {
		r := newRemote(t)
		r.queryStatus = http.StatusInternalServerError
		r.queryBody = "boom"
		if err := run(ctx, args(r, "-wait", "300ms"), io.Discard, func(string) string { return "" }); err == nil || !strings.Contains(err.Error(), "read back") {
			t.Fatalf("%v", err)
		}
	})
	t.Run("the query API does not answer JSON", func(t *testing.T) {
		r := newRemote(t)
		r.queryBody = "<html>"
		if err := run(ctx, args(r, "-wait", "300ms"), io.Discard, func(string) string { return "" }); err == nil || !strings.Contains(err.Error(), "JSON") {
			t.Fatalf("%v", err)
		}
	})
	t.Run("the value is not a number", func(t *testing.T) {
		r := newRemote(t)
		r.queryBody = `{"status":"success","data":{"result":[{"value":[1,"abc"]}]}}`
		if err := run(ctx, args(r, "-wait", "300ms"), io.Discard, func(string) string { return "" }); err == nil || !strings.Contains(err.Error(), "not a number") {
			t.Fatalf("%v", err)
		}
	})
	t.Run("another value is read", func(t *testing.T) {
		r := newRemote(t)
		if err := run(ctx, args(r, "-wait", "300ms", "-value", "7"), io.Discard, func(string) string { return "" }); err == nil || !strings.Contains(err.Error(), "wanted 7") {
			t.Fatalf("%v", err)
		}
	})
	t.Run("the sample never becomes readable", func(t *testing.T) {
		r := newRemote(t)
		r.emptyPolls = 1 << 20
		start := time.Now()
		if err := run(ctx, args(r, "-wait", "300ms"), io.Discard, func(string) string { return "" }); err == nil || !strings.Contains(err.Error(), "not readable yet") {
			t.Fatalf("%v", err)
		}
		if time.Since(start) > 5*time.Second {
			t.Fatal("the wait must end at its limit")
		}
	})
	t.Run("the context is cancelled while waiting", func(t *testing.T) {
		r := newRemote(t)
		r.emptyPolls = 1 << 20
		c, cancel := context.WithTimeout(ctx, 250*time.Millisecond)
		defer cancel()
		if err := run(c, args(r, "-wait", "1m"), io.Discard, func(string) string { return "" }); err == nil {
			t.Fatal("a cancelled context stops the wait")
		}
	})
}

func TestTheOptionsAreChecked(t *testing.T) {
	for name, a := range map[string][]string{
		"no urls":     {},
		"no query":    {"-write-url", "http://x"},
		"bad flag":    {"-nope"},
		"bad wait":    {"-write-url", "http://x", "-query-url", "http://y", "-wait", "soon"},
		"bad url":     {"-write-url", "http://bad host/", "-query-url", "http://y"},
		"bad query":   {"-write-url", "http://127.0.0.1:1/w", "-query-url", "http://bad host"},
		"no listener": {"-write-url", "http://127.0.0.1:1/w", "-query-url", "http://127.0.0.1:1"},
	} {
		if err := run(context.Background(), a, io.Discard, func(string) string { return "" }); err == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
}
