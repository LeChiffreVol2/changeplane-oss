// One process, one constrained suggestion. No tool, transcript, URL or file input.
import Foundation
import FoundationModels

struct Counts: Decodable {
    let intents, attempts, observations, windows: Int
    var valid: Bool {
        [intents, attempts, observations].allSatisfy { (0...10000).contains($0) }
            && (1...24).contains(windows)
    }
    var summary: String {
        "\(intents) intents, \(attempts) attempts, \(observations) observations, \(windows) windows"
    }
}

func emit(_ text: String) throws {
    try FileHandle.standardOutput.write(contentsOf: Data((text + "\n").utf8))
}

do {
    guard SystemLanguageModel.default.availability == .available else {
        try emit("UNAVAILABLE")
        exit(0)
    }
    try emit("READY system-local-v1")
    guard let line = readLine(), line.utf8.count <= 512 else { exit(2) }
    let retry = line == "RETRY"
    let prompt: String
    let choices: [String]
    if retry {
        prompt = "Choose a retry strategy. Share overlapping requests, release after either settlement, and handle synchronous throws through promise deferral."
        choices = ["reuse", "releaseSuccess", "releaseError", "deferCall"]
    } else {
        let inputs = try JSONDecoder().decode([Counts].self, from: Data(line.utf8))
        guard inputs.count == 2 && inputs.allSatisfy({ $0.valid }) else { exit(2) }
        prompt = """
        Pick which independent workload to inspect first for duplicate effects or retry risk.
        Both must run. Prefer higher retry pressure relative to intents. Break ties by smaller workload.
        First: \(inputs[0].summary). Second: \(inputs[1].summary).
        Set secondFirst true only if the second workload should run first.
        """
        choices = ["secondFirst"]
    }
    let root = DynamicGenerationSchema(name: "Suggestion", properties: choices.map {
        .init(name: $0, schema: .init(type: Bool.self))
    })
    let schema = try GenerationSchema(root: root, dependencies: [])
    guard SystemLanguageModel.default.availability == .available else { exit(2) }
    let session = LanguageModelSession(model: SystemLanguageModel.default, tools: [])
    try emit("START")
    let response = try await session.respond(to: prompt, schema: schema,
        options: GenerationOptions(samplingMode: .greedy, maximumResponseTokens: 200))
    let flags = try choices.map { try response.content.value(Bool.self, forProperty: $0) }
    let mask = flags.enumerated().reduce(0) { $0 | ($1.element ? 1 << $1.offset : 0) }
    try emit("CHOICE \(mask)")
} catch {
    try? emit("REFUSED")
    exit(0)
}
