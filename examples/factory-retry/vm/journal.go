// Storage for the local VM power-cut drill. The host verifies signatures and
// its last acknowledged digest before it permits any campaign action.
package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"io"
	"time"
)

const (
	page   = 4096
	limit  = 256 * 1024
	stride = 2 * (page + limit)
	slots  = 48
	magic  = "CPVMLOG1"
)

type disk interface {
	io.ReaderAt
	io.WriterAt
	Sync() error
}

type journal struct {
	drive                       disk
	records                     [][]byte
	pending                     []repair
	next, interrupted, repaired int
}

type repair struct {
	pos           int64
	before, after []byte
}

type entry struct {
	Body struct {
		Sequence int
		Phase    string
		Detail   struct {
			ID      string
			Attempt int
		}
	}
}

func check(ok bool) {
	if !ok {
		panic("journal held")
	}
}

func read(d disk, pos int64, n int) []byte {
	p := make([]byte, n)
	count, err := d.ReadAt(p, pos)
	check(err == nil && count == n)
	return p
}
func write(d disk, pos int64, p []byte) {
	n, err := d.WriteAt(p, pos)
	check(err == nil && n == len(p) && d.Sync() == nil)
}
func zero(b []byte) bool {
	for _, v := range b {
		if v != 0 {
			return false
		}
	}
	return true
}
func descriptor(seq int, payload []byte) []byte {
	b := make([]byte, page)
	copy(b, magic)
	binary.LittleEndian.PutUint32(b[8:], uint32(seq))
	binary.LittleEndian.PutUint32(b[12:], uint32(len(payload)))
	h := sha256.Sum256(payload)
	copy(b[16:], h[:])
	sum := sha256.Sum256(b[:48])
	copy(b[48:], sum[:])
	return b
}
func offset(i int) int64 { return int64(page + i*stride) }
func parse(b []byte, seq int) entry {
	var e entry
	check(seq < 40 && len(b) > 0 && len(b) <= limit && json.Unmarshal(b, &e) == nil &&
		e.Body.Sequence == seq && e.Body.Phase != "")
	return e
}

// Only an uncommitted interruption may leave a hole in physical slots.
// Never skip a damaged, acknowledged record or roll back the logical sequence.
func scan(d disk) *journal {
	j := &journal{drive: d}
	for i := 0; i < slots; i++ {
		pos := offset(i)
		header := read(d, pos, page)
		footer := read(d, pos+stride-page, page)
		if zero(header) {
			check(zero(footer))
			continue
		}
		check(i == j.next)
		j.next++
		seq := len(j.records)
		size := int(binary.LittleEndian.Uint32(header[12:]))
		sum := sha256.Sum256(header[:48])
		committed := !zero(footer)
		check(string(header[:8]) == magic && bytes.Equal(header[48:80], sum[:]) && zero(header[80:]) &&
			int(binary.LittleEndian.Uint32(header[8:])) == seq && size > 0 && size <= limit &&
			(!committed || bytes.Equal(header, footer)))
		target := pos + page + limit
		a, b := read(d, pos+page, size), read(d, target, size)
		if !bytes.Equal(header, descriptor(seq, a)) {
			if !bytes.Equal(header, descriptor(seq, b)) {
				// A torn first write has no replica and no commit footer.
				check(!committed && zero(b) && !zero(a) && a[len(a)-1] == 0)
				j.interrupted++
				continue
			}
			a, b = b, a
			target = pos + page
		}
		parse(a, seq)
		if !bytes.Equal(a, b) {
			check(bytes.HasPrefix(a, bytes.TrimRight(b, "\x00")))
			j.pending = append(j.pending, repair{target, b, a})
		}
		if !committed {
			j.pending = append(j.pending, repair{pos + stride - page, footer, header})
		}
		j.records = append(j.records, a)
	}
	return j
}

// Called only after the operator has verified the complete signed chain.
// Preserve the intact sibling even if another interruption hits the repair.
func (j *journal) restore() {
	for _, fix := range j.pending {
		check(bytes.Equal(read(j.drive, fix.pos, len(fix.before)), fix.before))
		write(j.drive, fix.pos, fix.after)
		check(bytes.Equal(read(j.drive, fix.pos, len(fix.after)), fix.after))
		if (fix.pos-page)%stride != stride-page {
			j.repaired++
		}
	}
	j.pending = nil
}

func (j *journal) append(data []byte, cut func(string, int, int, int)) {
	seq := len(j.records)
	e := parse(data, seq).Body
	check(j.next < slots && seq < 40 && len(j.pending) == 0)
	pos := offset(j.next)
	check(zero(read(j.drive, pos, stride)))
	tag := descriptor(seq, data)
	write(j.drive, pos, tag)
	for copyIndex := 0; copyIndex < 2; copyIndex++ {
		dst := pos + page + int64(copyIndex*limit)
		if cut != nil && e.Detail.ID == "web" &&
			((e.Phase == "STREAMING" && e.Detail.Attempt == 1 && copyIndex == 0) ||
				(e.Phase == "GENERATED" && e.Detail.Attempt == 2 && copyIndex == 1)) {
			part := data[:len(data)/2]
			write(j.drive, dst, part)
			cut(e.Phase, seq, len(part), len(data))
			// Keep writes in progress until the hypervisor takes away power.
			// The guest has no route to finish or acknowledge this record.
			until := time.Now().Add(10 * time.Second)
			for time.Now().Before(until) {
				write(j.drive, dst, part)
				time.Sleep(time.Millisecond)
			}
			panic("power cut timeout")
		}
		write(j.drive, dst, data)
	}
	write(j.drive, pos+stride-page, tag)
	j.records = append(j.records, data)
	j.next++
}
