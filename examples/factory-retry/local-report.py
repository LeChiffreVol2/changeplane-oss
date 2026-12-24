"""Aggregate redacted local trials. Only this reporter assigns qualification labels."""
from collections import Counter
from pathlib import Path
import csv
import hashlib
import json
import math
import re
import sys

root = Path(sys.argv[1])


def load(name):
    return json.loads((root / (name + ".json")).read_bytes())


def write(name, data):
    (root / (name + ".json")).write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")


def table(name, rows):
    with (root / (name + ".csv")).open("w", encoding="utf-8-sig", newline="") as f:
        out = csv.DictWriter(f, fieldnames=list(rows[0]))
        out.writeheader()
        out.writerows(rows)


def dist(nums):
    values = sorted(v for v in nums if v is not None)
    return {k: round(values[math.ceil(len(values)*fraction)-1], 3) if values else None
            for k, fraction in (("min", 0.000001), ("p50", .5), ("p95", .95), ("max", 1))}


def correct(r):
    return r.get("ok") is True


def result(rows):
    live = [r for r in rows if r["status"] == "STARTED"]
    seen = [r.get("selection", {}) for r in live]
    n = sum(map(correct, live))
    return dict(started=len(live), correct=n, notRun=len(rows)-len(live),
                elapsedMs=dist(r["elapsedMs"] for r in live),
                firstMs=dist(r.get("firstMs") for r in live), cpuMs=dist(r.get("cpuMs") for r in live),
                totalMs=round(sum(r["elapsedMs"] for r in live), 3),
                perCorrectMs=round(sum(r["elapsedMs"] for r in live)/n, 3) if n else None,
                peakKiB=max((r.get("peakKiB", 0) for r in live), default=None),
                tests=sum(r.get("tests", 0) for r in live), candidates=sum(r.get("candidates", 0) for r in live),
                retries=sum(r["retries"] for r in live), processes=sum(r.get("processStarts") or 0 for r in live),
                unknownProcesses=sum(r.get("processStarts") is None for r in live),
                localRequests=sum(s.get("requests", 0) for s in seen),
                selected=sum(s.get("selected") == "apple" for s in seen),
                fallbacks=dict(Counter(s["fallback"] for s in seen if s.get("fallback"))),
                policy=dict(Counter(s.get("policy") for s in seen)),
                decisions=dict(Counter(r["decision"] for r in live)))


def flat(row):
    sel = row.get("selection", {})
    return {**{k: row.get(k) for k in ("id","phase","type","arm","processMode","pin","isolate","status",
            "expected","decision","ok","elapsedMs","firstMs","cpuMs","peakKiB","tests","candidates",
            "processStarts","retries","code","reportHash")},
            **{k: sel.get(k) for k in ("policy","selected","requests","selectionMs","fallback","order")}}


info = load("environment")
baseline = load("baseline")
faults = load("faults")
gate = load("dispatch")
retry = load("retry")
money = load("money")
tasks = load("holdout")
policy = load("locked")
rows = [json.loads(r) for r in (root / "trials.jsonl").read_text().splitlines()]
hold = [r for r in rows if r["phase"] == "holdout"]
started = [r for r in hold if r["status"] == "STARTED"]
table("trials", [flat(r) for r in rows])
groups = {}
for group in ["all","fresh","reuse","inline","isolated","A","P","C","D","T"]:
    subset = [r for r in hold if group in ("all", r["processMode"], r["type"], "isolated" if r["isolate"] else "inline")]
    groups[group] = {a: result([r for r in subset if r["arm"] == a]) for a in "ABD"}
a, b, d = (groups["all"][k] for k in "ABD")
paired = []
for t in tasks:
    for mode in ["fresh","reuse"]:
        indexed = {r["arm"]:r for r in started if r["id"] == t["id"] and r["processMode"] == mode}
        for x, y in ("AB","AD","BD"):
            if x not in indexed or y not in indexed:
                continue
            left, right = indexed[x], indexed[y]
            paired.append(dict(id=t["id"], type=t["type"], processMode=mode, comparison=y+"-"+x,
                               deltaMs=right["elapsedMs"]-left["elapsedMs"],
                               bothCorrect=correct(left) and correct(right),
                               same=left.get("reportHash") == right.get("reportHash"),
                               firstDeltaMs=right["firstMs"]-left["firstMs"] if left.get("firstMs") is not None and right.get("firstMs") is not None else None))
table("paired", paired)
deltas = {k:dist(p["deltaMs"] for p in paired if p["comparison"] == k) for k in ("B-A","D-A","D-B")}
sends = load("receiver")
requests = {arm:sum(len(r["sends"][arm]) for r in sends) for arm in "RABD"}
required = Counter(event["kind"] for r in sends for event in r["sends"]["A"])
original = Counter(r["id"][0] for r in baseline["matrix"])
insufficient = sum(r["expected"] in ("UNAVAILABLE","INCOMPLETE") for r in baseline["matrix"])
quality = dict(missed=sum(r["expected"] == "INVESTIGATE" and r["decision"] != "INVESTIGATE" for r in started),
               falseAlerts=sum(r["expected"] == "NO_SIGNAL_OBSERVED" and r["decision"] == "INVESTIGATE" for r in started),
               falseClean=sum(r["expected"] in ("INCOMPLETE","UNAVAILABLE") and r["decision"] == "NO_SIGNAL_OBSERVED" for r in started),
               different=sum(not correct(r) for r in started))
costs = dict(scope="incremental external services inside the offline workload", currency="USD",
             measured={}, historical="UNKNOWN", electricity="UNKNOWN", humanMinutes="UNKNOWN",
             scenarios=money, hypotheses={"hosted70":"UNKNOWN","actualCI50":"UNKNOWN","human60":"UNKNOWN"})
events = gate["workload"]
outbound = Counter(e["service"] for e in events)
blocked = sum(e["decision"] == "DENIED" for e in events)
sent = sum(e["decision"] == "SENT" for e in events)
zero = info["loopbackProbe"] == "DENIED" and not events and gate["cloud"] == "NOT_RUN"
for k, stats in groups["all"].items():
    total = sent if zero and stats["started"] else None
    costs["measured"][k] = dict(usd=total, perCorrectUSD=total/stats["correct"] if total is not None and stats["correct"] else None)
before, after = [costs["measured"][k]["usd"] for k in "AD"]
costs.update(savedUSD=before-after if None not in (before,after) else None, percent=None)
meter = dict(denied=blocked, sent=sent, hosted=outbound["hosted"], github=outbound["github"], actions=outbound["actions"],
             probes=len(gate["probe"]), sharedStarts=gate["sharedWorkerStarts"], allTrials=result(rows),
             retryRequests=sum((r.get("suggestion") or {}).get("requests",0) for r in retry["trials"]),
             retryProcesses=sum(r["processes"] for r in retry["trials"]), outsideHarness="UNKNOWN")
strategies = {}
for method in ("enumeration","default","heuristic","apple"):
    matches = [r for r in retry["trials"] if r["method"] == method]
    strategies[method] = dict(count=len(matches), elapsed=dist(r["elapsedMs"] for r in matches),
                              meanTried=sum(r["candidates"] for r in matches)/len(matches) if matches else None,
                              suggestions=sum((r.get("suggestion") or {}).get("choice") is not None for r in matches))
all_ok = all(correct(r) for r in started) and all(p["same"] for p in paired)
ready = b["selected"] == b["started"] == 60
all_faults = all(r["ok"] for r in faults) and len(faults) == 17
qualified = []
for kind in "APCDT":
    pairs = [p for p in paired if p["type"] == kind and p["comparison"] == "B-A"]
    if ready and all_ok and all_faults and zero and len(pairs)==12 and all(p["deltaMs"]<0 for p in pairs):
        qualified.append(kind)
locked = all(hashlib.sha256((root / (name+".json")).read_bytes()).hexdigest()==policy[name]["manifest"]
             for name in ("development","holdout"))
mandatory = all(len(r.get("details", []))==2 for r in started)
measurements = dict(groups=groups,deltas=deltas,quality=quality,costs=costs,resources=meter,
                    retry=strategies, simulatedRequests=requests, required=required, baselineByType=original,
                    eligibleForReview=qualified, cloud="NOT_RUN", independent=len(tasks))
write("metrics",measurements)
checks = []


def check(code, expectation, actual, ok):
    status = "NOT_RUN" if ok is None else "PASS" if ok else "FAIL"
    checks.append(dict(id=code, expected=expectation, actual=str(actual), status=status))


check("L01","กฎเดิมและ CLI/MCP ให้ผลเดิม",f'{baseline["scenarios"]} กรณี รวม CLI/MCP',not any(baseline["scores"].values()))
check("L02","เลือก rules, apple, auto ได้",f'A {a["started"]} B {b["started"]} D {d["started"]}',a["started"] == d["started"] == 60)
check("L03","คำแนะนำจากข้อมูลจำนวนเท่านั้น ตรวจครบสองชุด",f'ใช้ Apple {b["selected"]} ครั้ง',mandatory and b["selected"]>0 if b["started"] else None)
check("L04","ตรึงเกณฑ์ต้นทุนก่อนชุดกันไว้",d["policy"],locked and len(d["policy"])>0)
check("L05","ไม่ตัดงานบังคับ เก็บเวลาพบปัญหา",f'{sum(r.get("firstMs") is not None for r in started)} ครั้งพบสัญญาณ',mandatory and all_ok)
check("L06","ตรวจผลผูกกับ revision และ policy",f'{len(paired)} คู่เทียบรายงานเต็ม',all_ok and all_faults)
check("L07","ล้มแล้วตรวจด้วยกฎหรือหยุด",f'{sum(r["ok"] for r in faults)}/{len(faults)} local peer',all_faults)
check("L08","จำกัดคำขอและพักเมื่อไม่แน่ใจ","หนึ่งครั้งต่อ pin ใน state เดิม",all_faults and all(r.get("selection",{}).get("requests",0)<=1 for r in started))
check("L09","ปิด network ทั้ง process tree และดักคำขอ",f'{len(gate["probe"])} probes ถูกปฏิเสธ',zero and len(gate["probe"])==4)
check("L10","วิธีใช้และวิธีปิดในคู่มือ","local-verify และ --mode rules",Path("docs/local-verification.md").is_file())
check("B01","ฐาน 36/87/200 รวมหลักฐานไม่พอ 47",f'{baseline["ids"]}/{baseline["scenarios"]}/{baseline["focalJobs"]} และ {insufficient}',(baseline["ids"],baseline["scenarios"],baseline["focalJobs"],insufficient)==(36,87,200,47))
check("B02","อย่างน้อย 30 งาน แยก 5 ประเภท",dict(Counter(t["type"] for t in tasks)),len(set(t["pin"] for t in tasks))>=30 and all(groups[k]["A"]["started"]>=12 for k in "APCDT"))
check("B03","มี seed, digest และสลับลำดับสมดุล",dict(Counter(t["order"] for t in tasks)),locked and set(Counter(t["order"] for t in tasks).values())=={5})
check("B04","Retry 16 จุดเริ่มต้นและตัวเทียบ",f'16 + default + heuristic + Apple {strategies["apple"]["suggestions"]}',strategies["enumeration"]["count"]==16 and all(r["ok"] for r in retry["trials"]))
check("B05","เวลา CPU, p50/p95, memory และผลต่างรายคู่",f'{len(paired)} คู่รวมรันซ้ำ',len(paired)>=60 and all("cpuMs" in r for r in started))
check("B06","ผลต่างผิดจากเฉลยเป็นศูนย์",quality,all_ok and not any(quality.values()))
check("B07","บัญชีที่ขอบเขตตัววัด",f'ปฏิเสธใน workload {blocked}, สำเร็จ {sent}',zero and all(r.get("children")==2*int(r["isolate"])+int(r["selection"]["started"]) for r in started if "selection" in r))
check("B08","แยกค่าใช้จริง ย้อนหลังและสมมติ","มีมิเตอร์เฉพาะงานในเครื่อง ย้อนหลัง UNKNOWN",zero)
check("B09","ปัดแยกงาน SKU โควตาและต้นทุนเครื่อง","หน่วยเงิน 1 ในล้านดอลลาร์",all(m["ok"] for m in money))
check("B10","ผ่านตัวอย่างเงินทั้งเจ็ด",sum(m["ok"] for m in money),len(money)==7 and all(m["ok"] for m in money))
check("B11","ใช้กฎต่อเมื่อยังไม่คุ้ม",f'กลุ่มที่ควรพิจารณา Apple {qualified}',not qualified or all_ok)
check("B12","รายงานและ SHA ทวนได้",info["commit"],len(info["commit"])==40 and locked)
for m in money:
    check(m["id"],str(m["expected"]),m["actual"],m["ok"])
write("criteria",checks)
table("expected-actual",checks)

def show(value):
    return "N/A" if value is None else str(value)


lines = ["# ผลตรวจต้นทุนของการตรวจงานในเครื่อง", "",
         f'{info["date"]} · source `{info["commit"]}` · macOS {info["os"]} {info["arch"]} · Node {info["node"]} · {info["go"]}',
         f'{info["cpus"]} CPU ตามระบบ · RAM {info["ram"]} ไบต์ · SystemLanguageModel.default รุ่นภายใน UNKNOWN · SHA ของ source ตัวแนะนำใน environment.json',
         "", "ข้อมูลสังเคราะห์ทั้งหมด วัดบนเครื่องเดียว ทดสอบตัวประเมินในเครื่อง ยังใช้รับรอง production หรือประมาณเงินในบัญชีจริงไม่ได้",
         "", "## คำแนะนำ", "",
         "คง rules เป็นค่าเริ่มต้น " + ("ยังไม่มีประเภทที่ Apple ชนะซ้ำครบทุกคู่โดยผลตรวจเท่าเดิม" if not qualified else "ให้ตรวจซ้ำก่อนพิจารณา Apple เฉพาะ "+str(qualified)),
         f'กลุ่ม D เรียก Apple {d["localRequests"]} ครั้งจาก {d["started"]} รอบ เหตุผล {d["policy"]} ส่วน B เลือกใช้ผล Apple {b["selected"]} รอบ fallback {b["fallbacks"]}',
         "กลุ่ม C เป็น NOT_RUN เพราะปิด cloud ตลอด แยกผล peer จำลองใน faults.json ไม่มี AI ที่ได้รับสิทธิ์รับงาน แก้ไฟล์หรือสั่ง GitHub",
         "", "## ผลตามกลุ่มและประเภท", "",
         "30 งานใหม่ ประเภทละ 6 งาน แต่ละงานวัดโปรเซสใหม่และใช้ซ้ำ รวม 60 รอบต่อกลุ่มที่เปิดใช้ สลับลำดับครบหกแบบ คอลัมน์เวลาเป็นมิลลิวินาที", "",
         "| ชุด | วิธี | ถูก/เริ่ม | Apple เรียก/ใช้ | ครบ p50/p95 | พบครั้งแรก p50/p95 | CPU p50/p95 | รวมต่อผลถูก | peak KiB |",
         "|---|---|---:|---:|---:|---:|---:|---:|---:|"]
for label, by_arm in groups.items():
    for arm, r in by_arm.items():
        percentiles = [show(r[k]["p50"])+"/"+show(r[k]["p95"]) for k in ("elapsedMs","firstMs","cpuMs")]
        lines.append(f'| {label} | {arm} | {r["correct"]}/{r["started"]} | {r["localRequests"]}/{r["selected"]} | '
                     + " | ".join(percentiles)+f' | {show(r["perCorrectMs"])} | {show(r["peakKiB"])} |')
lines += ["", "เก็บเวลาจากก่อนเปิด worker หรือส่งงานให้ worker เดิมจนได้ผลครบ รวมเริ่มและปิดโปรเซสใหม่ การอ่านข้อมูลและตรวจซ้ำ ไม่รวมสร้าง fixture และคอมไพล์ครั้งติดตั้ง การพบครั้งแรกเป็นเวลาในตัวตรวจถึงชุดหลักฐานแรกที่พบปัญหา ไม่มีการออกผลสุดท้ายล่วงหน้า",
          "ใช้ nearest rank แสดง min/p50/p95/max ของผลต่างรายคู่ใน metrics.json ค่าบวกคือช้าลง ผลรันซ้ำไม่เพิ่มขนาดตัวอย่างอิสระ ไม่มีการล้าง cache ระบบหรือบังคับสถานะโมเดลระหว่างรอบ Swift เริ่มใหม่ทุกคำขอ ทั้งสองโหมดมี warm-up แยก",
          "CPU ต่อแถวและ peak RSS วัดเฉพาะ Node worker ค่า peak ของ worker ที่ใช้ซ้ำเป็นค่าสูงสุดสะสม ไม่รวม process ลูกหรือบริการโมเดลระบบ รายงานเวลา CPU ที่ OS รวมให้ process ลูกใน usage.json ไม่มีตัววัดพลังงาน",
          "", "### เวลาหลังลบก่อนตามคู่", ""]
for k, v in deltas.items():
    lines.append(f'- {k} ค่าต่ำสุด {show(v["min"])} มัธยฐาน {show(v["p50"])} p95 {show(v["p95"])} สูงสุด {show(v["max"])} ms')
lines += ["", "### ความถูกต้องและงบ", "",
          f'- คุณภาพงานใหม่ {quality} แยกผล INCOMPLETE และ UNAVAILABLE ใน metrics.json การแจ้งเตือนต้องตรงสัญญาณและช่องว่างรายเกณฑ์ทุกตัว',
          f'- ฐานเดิม 36 ID 87 กรณี 200 งาน โดย {original} และหลักฐานไม่เพียงพอ {insufficient} กรณี ผลรายประเภทและ X อยู่ใน baseline.json ไม่นับซ้ำเป็นงานใหม่',
          f'- R จำลองส่งทุกรอบ {requests["R"]} ครั้ง A และ D ตามแผน {requests["A"]} ครั้ง คง {dict(required)} ' +
          (f'ลดคำขอจำลอง {requests["R"]-requests["A"]} ครั้ง ({100*(1-requests["A"]/requests["R"]):.2f}%)' if a["correct"]==d["correct"]==60 else "ยังไม่มีผลครบ ห้ามนับการประหยัด"),
          "- การส่ง R/A/B/D เกิดใน receiver จำลองตาม trace ที่กำหนดเท่านั้น ไม่มีนาที runner หรือ API จริง ไม่มีการยกเว้น required CI หรือ merge queue",
          f'- ค่าบริการภายนอกส่วนเพิ่มตามขอบเขตปิดเครือข่าย {costs["measured"]} ส่วนต่าง A กับ D USD {show(costs["savedUSD"])} อัตราลด N/A เพราะไม่มีฐานจ่าย',
          "- ต้นทุนต่อผลถูกต้องรวมทุกรอบที่เริ่มในชุดนั้นหารด้วยจำนวนผลถูกต้อง รวม fallback และความล้มเหลว กรณีตัวหารศูนย์ใช้ N/A ไม่อนุมานค่าบิลจาก log",
          "- ยอดย้อนหลัง ค่าไฟ อุปกรณ์ ดูแล เวลาและค่าเสียโอกาสของคนยังวัดไม่ได้ ไม่มีสิทธิ์และข้อมูลบัญชีเปรียบเทียบ เป้า hosted AI 70% รอบ CI จริง 50% และเวลาลงมือของคน 60% ยังวัดไม่ได้ทั้งสามข้อ",
          "- แบบจำลองตัวอย่าง M02–04 ใช้ราคาสังเคราะห์ตามข้อกำหนดวันที่ 12 ธันวาคม 2026 เท่านั้น USD 0.006 ต่อนาที ปัดขึ้นรายงานย่อย 61 และ 59 วินาที คิดสิทธิ์คงเหลือตาม SKU แล้วหักส่วนลด ปัดครึ่งขึ้นราย SKU หน่วยเงินใน M คือ 1 ในล้านดอลลาร์",
          "- เงินลดสุทธิเท่ากับก่อนลบหลัง รวมค่าใช้ API ค่าเหมาจ่ายและค่าเครื่องที่เพิ่ม จุดคุ้มทุนจำลองของการเลี่ยง 2 นาทีเกินสิทธิ์คือค่าใช้เพิ่มรวม USD 0.012 ถ้าอยู่ในโควตาทั้งหมดคือ USD 0 ไม่มีหลักฐานให้ใช้ราคานี้กับงานจริง",
          "", "### การวัดขอบเขตออฟไลน์", "",
          f'- นับฝั่ง worker ผ่าน child_process และโปรโตคอล START ของ Swift ทั้ง warm-up, development และ holdout มี {meter["allTrials"]["processes"]} process starts บวก worker ใช้ซ้ำ {meter["sharedStarts"]} และ {meter["allTrials"]["localRequests"]} คำขอโมเดล ส่วน Retry มี {meter["retryProcesses"]} โปรเซสและ {meter["retryRequests"]} คำขอ',
          f'- sandbox macOS ปฏิเสธ network ทั้งต้นไม้ ทดสอบปฏิเสธ loopback และตัวดักจำลอง {meter["probes"]} ครั้งก่อนส่ง ใน workload ปฏิเสธ {blocked} ส่งออก {sent} GitHub API {meter["github"]} Actions {meter["actions"]} hosted {meter["hosted"]}',
          "- นับ fetch, socket connect, datagram ใน driver และ worker แยกจากการทดสอบตัวดัก ไม่ได้วัดทุก syscall ภายใน binary หรือ OS daemon ไม่ทราบการทำงานนอกต้นไม้ ค่าใช้เครื่องมือผู้ดำเนินงาน และเวอร์ชันน้ำหนักโมเดล ตัวแนะนำใช้เฉพาะ SystemLanguageModel เมื่อพร้อม ไม่มี cloud fallback",
          "", "### Retry", "", "เทียบตัวค้นหา Go เดิมกับตัวตรวจ JS แยกโปรเซส ใช้ heuristic จาก trace พัฒนา pp, psp, pfp และคัดตามจำนวน candidate ก่อนทวนทั้ง 16 ค่า ไม่มีการบูต VM หรือทดสอบ client ภายนอก", ""]
for key, r in strategies.items():
    lines.append(f'- {key} รวม {r["count"]} รอบ candidate เฉลี่ย {show(r["meanTried"])} เวลา p50 {show(r["elapsed"]["p50"])} ms คำแนะนำจริง {r["suggestions"]}')
lines += ["", "## เทียบผล 29 ข้อ", "", "| ID | คาดหวัง | ผลวัด | สถานะ |","|---|---|---|---|"]
lines.extend("| {id} | {expected} | {actual} | {status} |".format(**row) for row in checks)
lines += ["", "## ทวนจาก source ที่ตรวจสอบแล้ว", "", "```sh",
          "python3 -I examples/factory-retry/local-benchmark.py "+("--rules" if info["apple"]=="NOT_REQUESTED" else "--apple")+" output-local-new",
          "```", "", "ใช้โฟลเดอร์ใหม่ รายงานเก็บในเครื่องเท่านั้น ตรวจ SHA256SUMS ก่อนใช้ซ้ำ ดู policy.json, locked.json, trials.csv, paired.csv, faults.json และ expected-actual.csv",
          "การประเมินนี้ไม่ครอบคลุม live CI ลูกค้าจริง การอนุมัติโดยมนุษย์ ค่าใช้จ่ายตามใบแจ้งหนี้ การกู้ Codex/Claude Code หรือการตัดไฟ VM"]
(root / "readiness-th.md").write_text("\n".join(lines)+"\n")
files = sorted(f for f in root.iterdir() if f.is_file() and f.name != "SHA256SUMS")
for f in files:
    if re.search(rb'private-marker|raw-message|synthetic-user|@example\.invalid|PRIVATE KEY|/Users/|"traceId":|"signature":', f.read_bytes()):
        raise SystemExit("Redaction check failed")
(root / "SHA256SUMS").write_text("".join(hashlib.sha256(f.read_bytes()).hexdigest()+"  "+f.name+"\n" for f in files))
if any(r["status"]=="FAIL" for r in checks):
    raise SystemExit("Review failed criteria before using the results.")
