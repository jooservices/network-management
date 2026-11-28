// Command remotewrite is the spike of JOONETM-297. It pushes one sample series to a Prometheus remote-write endpoint and reads it
// back with the PromQL HTTP API, and reports how long each step took. It runs against Prometheus, VictoriaMetrics or OpenObserve
// and is not part of the binary of the product.
//
//	go run ./tools/spikes/remotewrite -write-url http://127.0.0.1:59090/api/v1/write -query-url http://127.0.0.1:59090
//
// The remote-write request is built by hand (a protobuf message compressed with the snappy block format, the format of the
// remote-write specification 1.0) so the spike needs no Prometheus library.
package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/golang/snappy"
)

// label is one name and value of a series.
type label struct{ name, value string }

func main() {
	if err := run(context.Background(), os.Args[1:], os.Stdout, os.Getenv); err != nil {
		fmt.Fprintln(os.Stderr, "remotewrite:", err)
		os.Exit(1)
	}
}

type options struct {
	writeURL, queryURL, user, passwordVar, metric string
	wait                                          time.Duration
	value                                         float64
}

func parse(args []string) (options, error) {
	var o options
	fs := flag.NewFlagSet("remotewrite", flag.ContinueOnError)
	fs.StringVar(&o.writeURL, "write-url", "", "the remote-write endpoint, for example http://127.0.0.1:59090/api/v1/write")
	fs.StringVar(&o.queryURL, "query-url", "", "the base URL of the PromQL HTTP API, for example http://127.0.0.1:59090")
	fs.StringVar(&o.user, "user", "", "user name for basic authentication (empty: none)")
	fs.StringVar(&o.passwordVar, "password-env", "", "name of the environment variable that holds the password")
	fs.StringVar(&o.metric, "metric", "netmgmt_spike_sample", "metric name of the series")
	fs.DurationVar(&o.wait, "wait", 30*time.Second, "how long to wait for the sample to be readable")
	fs.Float64Var(&o.value, "value", 42, "value of the sample")
	if err := fs.Parse(args); err != nil {
		return o, err
	}
	if o.writeURL == "" || o.queryURL == "" {
		return o, errors.New("-write-url and -query-url are required")
	}
	return o, nil
}

// run pushes the series, reads it back and prints one line per step.
func run(ctx context.Context, args []string, out io.Writer, getenv func(string) string) error {
	o, err := parse(args)
	if err != nil {
		return err
	}
	password := ""
	if o.passwordVar != "" {
		password = getenv(o.passwordVar)
	}
	now := time.Now()
	series := []label{
		{"__name__", o.metric}, {"node_id", "spike-1"}, {"node_name", "spike-node"}, {"zone", "lab"},
		{"vendor", "spike"}, {"model", "s1"}, {"ifName", "lo"}, {"ifAlias", "loopback"},
	}
	body := snappy.Encode(nil, encodeWriteRequest(series, o.value, now.UnixMilli()))

	c := client{http: &http.Client{Timeout: 15 * time.Second}, user: o.user, password: password}
	begin := time.Now()
	status, err := c.write(ctx, o.writeURL, body)
	writeMS := time.Since(begin).Milliseconds()
	if err != nil {
		return fmt.Errorf("write: %w", err)
	}
	fmt.Fprintf(out, "write    status=%d  took=%dms  bytes=%d\n", status, writeMS, len(body))
	if status/100 != 2 {
		return fmt.Errorf("write: the endpoint answered %d", status)
	}

	acked := time.Now()
	value, polls, err := c.waitFor(ctx, o.queryURL, fmt.Sprintf(`%s{node_id="spike-1"}`, o.metric), o.value, o.wait)
	if err != nil {
		return fmt.Errorf("read back: %w", err)
	}
	fmt.Fprintf(out, "readback value=%v  readable_after=%dms  polls=%d\n", value, time.Since(acked).Milliseconds(), polls)
	return nil
}

type client struct {
	http     *http.Client
	user     string
	password string
}

func (c client) do(ctx context.Context, req *http.Request) (*http.Response, error) {
	if c.user != "" {
		req.SetBasicAuth(c.user, c.password)
	}
	return c.http.Do(req.WithContext(ctx))
}

// write sends the snappy-compressed request and returns the HTTP status.
func (c client) write(ctx context.Context, target string, body []byte) (int, error) {
	req, err := http.NewRequest(http.MethodPost, target, bytes.NewReader(body))
	if err != nil {
		return 0, err
	}
	req.Header.Set("Content-Encoding", "snappy")
	req.Header.Set("Content-Type", "application/x-protobuf")
	req.Header.Set("X-Prometheus-Remote-Write-Version", "0.1.0")
	resp, err := c.do(ctx, req)
	if err != nil {
		return 0, err
	}
	defer func() { _ = resp.Body.Close() }()
	_, _ = io.Copy(io.Discard, resp.Body)
	return resp.StatusCode, nil
}

// waitFor polls an instant query until it returns the wanted value or the wait ends. It returns the value and the number of polls.
func (c client) waitFor(ctx context.Context, base, query string, want float64, wait time.Duration) (float64, int, error) {
	deadline := time.Now().Add(wait)
	polls := 0
	var last error
	for {
		polls++
		v, ok, err := c.instant(ctx, base, query)
		switch {
		case err != nil:
			last = err
		case ok && v == want:
			return v, polls, nil
		case ok:
			last = fmt.Errorf("the series reads %v, wanted %v", v, want)
		default:
			last = errors.New("the series is not readable yet")
		}
		if time.Now().After(deadline) {
			return 0, polls, fmt.Errorf("after %s: %w", wait, last)
		}
		select {
		case <-ctx.Done():
			return 0, polls, ctx.Err()
		case <-time.After(100 * time.Millisecond):
		}
	}
}

// instant runs an instant query and returns the value of the first series, if there is one.
func (c client) instant(ctx context.Context, base, query string) (float64, bool, error) {
	req, err := http.NewRequest(http.MethodGet, strings.TrimRight(base, "/")+"/api/v1/query?query="+url.QueryEscape(query), nil)
	if err != nil {
		return 0, false, err
	}
	resp, err := c.do(ctx, req)
	if err != nil {
		return 0, false, err
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return 0, false, err
	}
	if resp.StatusCode != http.StatusOK {
		return 0, false, fmt.Errorf("the query API answered %d", resp.StatusCode)
	}
	var doc struct {
		Status string `json:"status"`
		Data   struct {
			Result []struct {
				Value [2]any `json:"value"`
			} `json:"result"`
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return 0, false, fmt.Errorf("the query API did not answer JSON: %w", err)
	}
	if doc.Status != "success" || len(doc.Data.Result) == 0 {
		return 0, false, nil
	}
	text, _ := doc.Data.Result[0].Value[1].(string)
	v, err := strconv.ParseFloat(text, 64)
	if err != nil {
		return 0, false, fmt.Errorf("the value %q is not a number", text)
	}
	return v, true, nil
}

// encodeWriteRequest builds a prometheus.WriteRequest with one time series and one sample (remote-write specification 1.0):
// WriteRequest{timeseries=1}, TimeSeries{labels=1, samples=2}, Label{name=1, value=2}, Sample{value=1 double, timestamp=2 int64}.
// The labels are sorted by name, as the specification requires.
func encodeWriteRequest(labels []label, value float64, timestampMS int64) []byte {
	sorted := append([]label(nil), labels...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].name < sorted[j].name })
	var series []byte
	for _, l := range sorted {
		var m []byte
		m = appendString(m, 1, l.name)
		m = appendString(m, 2, l.value)
		series = appendBytes(series, 1, m)
	}
	var sample []byte
	sample = append(sample, key(1, 1)) // wire type 1: fixed 64 bits
	sample = binary.LittleEndian.AppendUint64(sample, math.Float64bits(value))
	sample = append(sample, key(2, 0)) // wire type 0: varint
	sample = binary.AppendUvarint(sample, uint64(timestampMS))
	series = appendBytes(series, 2, sample)
	return appendBytes(nil, 1, series)
}

func key(field, wire int) byte { return byte(field<<3 | wire) }

func appendBytes(b []byte, field int, v []byte) []byte {
	b = append(b, key(field, 2))
	b = binary.AppendUvarint(b, uint64(len(v)))
	return append(b, v...)
}

func appendString(b []byte, field int, v string) []byte { return appendBytes(b, field, []byte(v)) }
