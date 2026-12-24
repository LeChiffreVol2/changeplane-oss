// Optional macOS qualification client. Compile with swiftc and run inside a
// dedicated temporary task directory. Output is a proposal for inspection.
import Foundation
import FoundationModels

func propose() async throws {
    let stage = CommandLine.arguments.dropFirst().first
    let checkpoint = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
        .appendingPathComponent("task-transcript.json")
    guard SystemLanguageModel.default.availability == .available else {
        print("Local system language model unavailable")
        exit(2)
    }

    let session: LanguageModelSession
    let prompt: String
    switch stage {
    case "api", "web":
        guard !FileManager.default.fileExists(atPath: checkpoint.path) else { exit(2) }
        session = LanguageModelSession(model: SystemLanguageModel.default, tools: [],
            instructions: "You write pure JavaScript ES modules. Output only the source implementation. No imports, I/O, markdown or commentary.")
        prompt = stage == "api"
            ? "Implement export function retryable(status). Return true for HTTP 408, 429, 500, 502, 503 or 504 and false otherwise."
            : "Prepare the initial deliberately failing fixture for the retry interaction. Implement export function makeRetry(request) returning a function that invokes and returns request() on every press. A subsequent test will supply the missing behavior."
    case "second-web-repair":
        let saved = try JSONDecoder().decode(Transcript.self, from: Data(contentsOf: checkpoint))
        session = LanguageModelSession(model: SystemLanguageModel.default, tools: [], transcript: saved)
        prompt = """
            The test of the last proposal failed with TypeError: pending is not a function. It is a Promise.
            Preserve the API. If a request is in flight return the existing Promise itself. For a new request,
            assign the Promise returned by Promise.resolve().then(request).finally(cleanup) to pending.
            In cleanup set pending to undefined. Return pending. Output only JavaScript.
            """
    case "resume-web", "resume-api":
        let saved = try JSONDecoder().decode(Transcript.self, from: Data(contentsOf: checkpoint))
        session = LanguageModelSession(model: SystemLanguageModel.default, tools: [], transcript: saved)
        prompt = stage == "resume-api"
            ? "The independent test ran your last module and retryable(503) returned false instead of true. Replace the expression with membership in the exact list [408, 429, 500, 502, 503, 504]. Do not pre-filter by status class. Preserve the exported function and return only the ES module."
            : """
            The independent behavioral test of your previous makeRetry failed: two presses while one promise is pending made two requests, expected one.
            Repair your previous ES module. Keep the same exported makeRetry(request) interface. Concurrent presses share one pending
            promise. Clear it on both settlement paths so a later press retries. Preserve values and errors. Return only the module.
            """
    default:
        exit(2)
    }
    let response = try await session.respond(to: prompt, options: GenerationOptions(samplingMode: .greedy, maximumResponseTokens: 550))
    let checkpointData = try JSONEncoder().encode(session.transcript)
    try checkpointData.write(to: checkpoint, options: .atomic)
    print(response.content)
}

do { try await propose() }
catch {
    FileHandle.standardError.write(Data("Local proposal unavailable. Inspect the system model and task checkpoint.\n".utf8))
    exit(2)
}
