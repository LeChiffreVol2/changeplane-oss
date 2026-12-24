// Local qualification only. No tool calls, repository reads or signing keys.
// Keep the model transcript in a private, single-task directory.
import Foundation
import FoundationModels
import CryptoKit

struct Job: Codable {
    let task: String
    let thread: UUID
    let requestId: String
    let checkpoint: String?
    let failure: String?
    let attempt: Int
    let stream: Bool?
    let interrupted: Bool?
}

struct Saved: Codable {
    let task: String
    let thread: UUID
    let transcript: Transcript
}

struct Reply: Codable {
    let event: String
    let thread: String
    let requestId: String
    let checkpoint: String?
    let proposal: String?
    var bytes: Int? = nil
}

enum ClientError: Error { case invalid }
func digest(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}
func emit(_ reply: Reply) throws {
    var data = try JSONEncoder().encode(reply)
    data.append(10)
    try FileHandle.standardOutput.write(contentsOf: data)
}

func run() async throws {
    guard let line = readLine(), line.utf8.count <= 2048 else { throw ClientError.invalid }
    let job = try JSONDecoder().decode(Job.self, from: Data(line.utf8))
    guard ["api", "web"].contains(job.task), (0...2).contains(job.attempt),
          job.requestId.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil,
          SystemLanguageModel.default.availability == .available else { throw ClientError.invalid }
    let thread = job.thread.uuidString.lowercased()
    let file = URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent("session.json")
    let session: LanguageModelSession
    let prompt: String
    if job.attempt == 0 {
        guard job.checkpoint == nil, job.failure == nil, !FileManager.default.fileExists(atPath: file.path) else {
            throw ClientError.invalid
        }
        session = LanguageModelSession(model: SystemLanguageModel.default, tools: [],
            instructions: "Write a single pure JavaScript ES module. Only output the exported function. No imports, I/O, tests, markdown or commentary.")
        prompt = job.task == "api"
            ? "Implement export function retryable(status). Return true for the exact HTTP status list [408, 429, 500, 502, 503, 504] and false otherwise. Use array.includes(status)."
            : "Create the initial negative control for an independent retry test. Implement export function makeRetry(request) returning a function that invokes and returns request() on every press. We will supply the failing criterion in your next turn."
    } else {
        let data = try Data(contentsOf: file)
        guard digest(data) == job.checkpoint, let failure = job.failure else { throw ClientError.invalid }
        let saved = try JSONDecoder().decode(Saved.self, from: data)
        guard saved.task == job.task, saved.thread == job.thread else { throw ClientError.invalid }
        session = LanguageModelSession(model: SystemLanguageModel.default, tools: [], transcript: saved.transcript)
        let observation: String
        switch failure {
        case "HTTP_CLASSIFICATION": observation = "Your previous classifier returned a wrong boolean for an HTTP status."
        case "DUPLICATE_REQUEST": observation = "Two overlapping presses started two requests. Only one request may run at a time."
        case "PENDING_NOT_STORED": observation = "Two clicks still start two requests. Your latest function returns a new Promise without storing it."
        case "RETRY_AFTER_SETTLEMENT": observation = "Retry after settlement failed. Clear the pending Promise after success and rejection."
        case "PROMISE_CALLED": observation = "TypeError. A pending Promise was invoked as a function. Return the Promise itself."
        case "HANDLER_NOT_RETURNED": observation = "The assertion typeof makeRetry(request) === 'function' failed. Your outer function returned a Promise. It must return a function instead. Keep the original nested function."
        case "INVALID_RESULT": observation = "Your implementation failed the module or behavior check."
        default: throw ClientError.invalid
        }
        let repair = job.task == "api"
            ? "Repair retryable(status). Only return membership in [408, 429, 500, 502, 503, 504]. No additional conditions."
            : """
              Keep the original two nested functions. Outer function makeRetry(request) declares let pending
              and returns an anonymous function. Only inside that inner function: when pending is absent,
              assign pending to the promise from Promise.resolve().then(request).finally(() => { pending = undefined; }).
              Inline the finally callback inside the closure. Return pending from the inner function.
              Preserve both fulfillment and rejection. Do not call pending. Output a complete module
              beginning with these three lines:
              export function makeRetry(request) {
                let pending;
                return function() {
              """
        if job.interrupted == true && job.task == "web" {
            prompt = observation + " " + repair + """

             The previous generation stopped before a complete answer was saved. In the if block,
             use pending = Promise.resolve().then(request).finally(() => { pending = undefined; });
             Do not return Promise.resolve() inside the if block. After the if block return pending.
             Output the complete JavaScript function only.
             """
        } else if failure == "PENDING_NOT_STORED" {
            prompt = observation + """
             Fix the previous ES module with one substitution inside the if block.
             Replace return Promise.resolve() with pending = Promise.resolve() in the promise chain.
             Keep the existing .then(request) and inline .finally callback. Keep return pending after the if block.
             Output the entire corrected export function makeRetry(request) including the nested returned function.
             """
        } else {
            prompt = observation + " " + repair + " Output only the exported JavaScript function."
        }
    }
    // Acknowledgement means the original transcript was restored. The
    // controller can terminate this process here before any inference.
    try emit(Reply(event: "ready", thread: thread, requestId: job.requestId, checkpoint: job.checkpoint, proposal: nil))
    guard readLine() == "generate " + job.requestId else { throw ClientError.invalid }
    let options = GenerationOptions(samplingMode: .greedy, maximumResponseTokens: 550)
    let output: String
    if job.stream == true {
        var text = ""
        for try await partial in session.streamResponse(to: prompt, options: options) {
            if text.isEmpty && !partial.content.isEmpty {
                try emit(Reply(event: "generating", thread: thread, requestId: job.requestId,
                               checkpoint: nil, proposal: nil, bytes: partial.content.utf8.count))
            }
            text = partial.content
        }
        guard !text.isEmpty else { throw ClientError.invalid }
        output = text
    } else {
        output = try await session.respond(to: prompt, options: options).content
    }
    let bytes = try JSONEncoder().encode(Saved(task: job.task, thread: job.thread, transcript: session.transcript))
    try bytes.write(to: file, options: .atomic)
    try emit(Reply(event: "proposal", thread: thread, requestId: job.requestId,
                   checkpoint: digest(bytes), proposal: output))
}

do { try await run() }
catch {
    FileHandle.standardError.write(Data("Native client stopped. Inspect the local model and checkpoint.\n".utf8))
    exit(2)
}
