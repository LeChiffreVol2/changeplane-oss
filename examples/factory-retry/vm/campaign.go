// One offline issue, two local PRs. All mutable campaign state and Git
// objects live on the guest volume. No host cursor or recovery instruction.
package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha1" // Git's object format only. Evidence uses SHA-256 and Ed25519.
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
)

func encoded(v any) []byte   { b, err := json.Marshal(v); check(err == nil); return b }
func decode(b []byte, v any) { check(json.Unmarshal(b, v) == nil && bytes.Equal(b, encoded(v))) }
func digest(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }
func sumJSON(v any) string   { return digest(encoded(v)) }

const broken = "export const makeRetry = request => request;\n"
const api = "export const retryable = status => [408, 429, 500, 502, 503, 504].includes(status);\n"

// A small content-addressed Git store. Replay imports these exact preimages
// with Git, checks both parents, and runs the independent Node holdout.
type graph struct {
	Objects                          map[string][]byte
	Base, API, Broken, Web, Combined string
}

func (g *graph) put(kind string, b []byte) string {
	object := append([]byte(fmt.Sprintf("%s %d%c", kind, len(b), 0)), b...)
	id := fmt.Sprintf("%x", sha1.Sum(object))
	g.Objects[id] = object
	return id
}
func (g *graph) commit(a, w, message string, parents ...string) string {
	var tree []byte
	for _, file := range [][2]string{{"api.mjs", a}, {"web.mjs", w}} {
		if file[1] == "" {
			continue
		}
		id, err := hex.DecodeString(g.put("blob", []byte(file[1])))
		check(err == nil)
		tree = append(tree, []byte("100644 "+file[0]+"\x00")...)
		tree = append(tree, id...)
	}
	text := "tree " + g.put("tree", tree) + "\n"
	for _, p := range parents {
		text += "parent " + p + "\n"
	}
	const who = " Retry <local@example.invalid> 1700000000 +0000\n"
	return g.put("commit", []byte(text+"author"+who+"committer"+who+"\n"+message+"\n"))
}
func history(volume, source string) graph {
	g := graph{Objects: map[string][]byte{}}
	g.Base = g.commit("", "", "Synthetic issue 1 "+volume)
	g.API = g.commit(api, "", "API retry classifier", g.Base)
	g.Broken = g.commit("", broken, "Web negative control", g.Base)
	g.Web = g.Broken
	if source != "" {
		g.Web = g.commit("", source, "Share the pending request", g.Broken)
		g.Combined = g.commit(api, source, "Local integration only", g.API, g.Web)
	}
	return g
}

type launch struct {
	Volume, Runtime string
	Deadline        int64
	Model           bool
}
type detail struct {
	ID      string
	Attempt int
}
type body struct {
	Sequence                                     int
	Phase, Previous, Origin, Request, Checkpoint string
	At                                           int64
	Detail                                       detail
	Answer                                       *proposal `json:",omitempty"`
	Git                                          *graph    `json:",omitempty"`
}
type signed struct {
	Body      body
	Signature []byte
}

func signing(b body) []byte { return append([]byte("changeplane.vm.issue.v1\x00"), encoded(b)...) }

type controller struct {
	launch launch
	key    ed25519.PrivateKey
	log    *journal
	job    task
	last   body
	answer *proposal
	result *graph
	head   string
	now    func() int64
}

const window = 15 * 60 * 1000
const witness = 28 * 1024 * 1024

func openController(l launch, seed []byte, d disk, now func() int64) *controller {
	check(len(seed) == 32 && digest(seed) == l.Volume && len(l.Runtime) == 64)
	c := &controller{launch: l, key: ed25519.NewKeyFromSeed(seed), log: scan(d), now: now, last: body{Phase: "NEW", Sequence: -1}}
	initial := history(l.Volume, "")
	c.job = retryTask(sumJSON([]string{"issue-1/web", sumJSON(l), initial.API, initial.Broken}))
	// Validate the complete record chain, including the yet-unacknowledged
	// tail, before repairing anything. Witnesses cannot recreate a record.
	for i, p := range c.log.records {
		var rec signed
		decode(p, &rec)
		check(ed25519.Verify(c.key.Public().(ed25519.PublicKey), signing(rec.Body), rec.Signature))
		c.accept(rec.Body)
		c.head = digest(p)
		check(i == c.last.Sequence)
	}
	n := len(c.log.records)
	for i := 0; i < 40; i++ {
		pin := read(d, witness+int64(i*page), page)
		if i >= n {
			check(zero(pin))
			continue
		}
		expected := descriptor(i, c.log.records[i])
		check(bytes.Equal(pin, expected) || (i == n-1 && zero(pin)))
	}
	if c.last.Phase != "SEALED" {
		c.checkTime()
	}
	c.log.restore()
	if n > 0 && zero(read(d, witness+int64((n-1)*page), page)) {
		c.pin(n - 1)
	}
	return c
}
func (c *controller) checkTime() {
	now := c.now()
	check(now >= c.last.At && now >= c.launch.Deadline-window && now < c.launch.Deadline)
}
func (c *controller) pin(i int) {
	pos := int64(witness + i*page)
	check(zero(read(c.log.drive, pos, page)))
	write(c.log.drive, pos, descriptor(i, c.log.records[i]))
}
func (c *controller) accept(b body) {
	prev := c.last
	check(b.Sequence == prev.Sequence+1 && b.Origin == sumJSON(c.launch) && b.Previous == c.head &&
		b.Request == c.job.Request && b.Checkpoint == c.job.Checkpoint && b.Detail.ID == "web" &&
		b.At >= prev.At && b.At >= c.launch.Deadline-window && b.At < c.launch.Deadline)
	attempt := prev.Detail.Attempt
	switch b.Phase {
	case "READY":
		check(prev.Phase == "NEW" && b.Git != nil && sumJSON(b.Git) == sumJSON(history(c.launch.Volume, "")))
	case "IN_FLIGHT":
		check(prev.Phase == "READY" || prev.Phase == "INTERRUPTED")
		attempt++
		check(attempt <= 2)
	case "STREAMING":
		check(prev.Phase == "IN_FLIGHT")
	case "INTERRUPTED":
		check(prev.Phase == "IN_FLIGHT" || prev.Phase == "STREAMING")
	case "GENERATED":
		check(prev.Phase == "STREAMING" && b.Answer != nil)
		p := *b.Answer
		// Verification must not re-run generation on boot. The only permitted
		// repair in this exercise must satisfy all four policy conditions.
		check(p.Hint >= 0 && p.Hint < 16 && (c.launch.Model || p.Hint == 0) &&
			p.Mask == (reuse|clearOnSuccess|clearOnError|deferred) &&
			p.Tried == (p.Mask^p.Hint)+1 && p.Source == render(p.Mask))
		c.answer = b.Answer
	case "APPLIED":
		check(prev.Phase == "GENERATED" && b.Git != nil && c.answer != nil &&
			sumJSON(b.Git) == sumJSON(history(c.launch.Volume, c.answer.Source)))
		c.result = b.Git
	case "SEALED":
		check(prev.Phase == "APPLIED")
	default:
		panic("unexpected phase")
	}
	check(b.Detail.Attempt == attempt && (b.Answer != nil) == (b.Phase == "GENERATED") &&
		(b.Git != nil) == (b.Phase == "READY" || b.Phase == "APPLIED"))
	c.last = b
}
func (c *controller) append(phase string, answer *proposal, cut func(string, int, int, int)) {
	c.checkTime()
	b := body{Sequence: c.last.Sequence + 1, Phase: phase, Previous: c.head, Origin: sumJSON(c.launch), At: c.now(),
		Request: c.job.Request, Checkpoint: c.job.Checkpoint, Detail: detail{"web", c.last.Detail.Attempt}, Answer: answer}
	switch phase {
	case "READY":
		g := history(c.launch.Volume, "")
		b.Git = &g
	case "IN_FLIGHT":
		b.Detail.Attempt++
	case "APPLIED":
		g := history(c.launch.Volume, c.answer.Source)
		b.Git = &g
	}
	c.accept(b)
	p := encoded(signed{b, ed25519.Sign(c.key, signing(b))})
	c.log.append(p, cut)
	c.pin(b.Sequence)
	c.head = digest(p)
}

func (c *controller) advance(turn func(*controller)) {
	for {
		switch c.last.Phase {
		case "NEW":
			c.append("READY", nil, nil)
		case "READY", "INTERRUPTED":
			c.append("IN_FLIGHT", nil, nil)
			turn(c)
			check(c.last.Phase == "GENERATED")
		case "IN_FLIGHT", "STREAMING":
			c.append("INTERRUPTED", nil, nil)
		case "GENERATED":
			c.append("APPLIED", nil, nil)
		case "APPLIED":
			c.append("SEALED", nil, nil)
		case "SEALED":
			return
		default:
			panic("held")
		}
	}
}
