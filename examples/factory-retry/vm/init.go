//go:build linux

// PID 1 of the isolated power-cut exercise. No network, shell or host files.
// The disk is a bounded append-only log. A header reserves a physical slot,
// two records follow and a matching footer marks acknowledged data.
package main

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"os"
	"strings"
	"syscall"
)

func main() {
	if os.Getpid() != 1 {
		os.Exit(2)
	}
	defer func() {
		if recover() != nil {
			fmt.Println("CP HELD")
			poweroff()
		}
	}()
	check(syscall.Mount("proc", "/proc", "proc", 0, "") == nil)
	boot, err := os.ReadFile("/proc/sys/kernel/random/boot_id")
	check(err == nil)
	raw(0)
	d, err := os.OpenFile("/dev/vda", os.O_RDWR, 0)
	check(err == nil)
	super := read(d, 0, page)
	sum := sha256.Sum256(super[:40])
	check(string(super[:8]) == magic && bytes.Equal(super[40:72], sum[:]) && zero(super[72:]))
	j := scan(d)
	send("BOOT %s %x %d", strings.TrimSpace(string(boot)), super[8:40], j.interrupted)
	for _, rec := range j.records {
		send("RECORD %s", base64.StdEncoding.EncodeToString(rec))
	}
	// Every guest boot initiates the same recovery handshake.
	send("RUN %d", len(j.records))
	input := bufio.NewScanner(os.Stdin)
	input.Buffer(make([]byte, 4096), 2*limit)
	verified := false
	for input.Scan() {
		line := input.Text()
		if line == "VERIFIED" {
			check(!verified && len(j.records) > 0)
			j.restore()
			verified = true
			send("RESTORED %d", j.repaired)
			continue
		}
		check(verified || len(j.records) == 0)
		if line == "FINISH" {
			check(len(j.records) > 0 && parse(j.records[len(j.records)-1], len(j.records)-1).Body.Phase == "SEALED")
			send("DONE %d", len(j.records))
			poweroff()
		}
		check(strings.HasPrefix(line, "APPEND "))
		data, err := base64.StdEncoding.DecodeString(line[7:])
		check(err == nil)
		j.append(data, func(phase string, seq, n, total int) { send("CUT %s %d %d %d", phase, seq, n, total) })
		h := sha256.Sum256(data)
		send("ACK %d %s", len(j.records), hex.EncodeToString(h[:]))
	}
	panic("controller disconnected")
}
