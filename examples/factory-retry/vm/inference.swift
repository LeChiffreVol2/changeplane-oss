// Stateless, one generation per process. Only the typed search hint can
// leave this process. There is no tool, task identifier, transcript or disk API.
import Foundation
import FoundationModels

let choices = ["reuse", "releaseSuccess", "releaseError", "deferCall"]

func emit(_ line: String) throws {
    try FileHandle.standardOutput.write(contentsOf: Data((line + "\n").utf8))
}

do {
    guard SystemLanguageModel.default.availability == .available else { exit(2) }
    let session = LanguageModelSession(model: SystemLanguageModel.default, tools: [])
    let strategy = DynamicGenerationSchema(name: "Strategy", properties: choices.map {
        .init(name: $0, schema: .init(type: Bool.self))
    })
    let schema = try GenerationSchema(root: strategy, dependencies: [])
    let stream = session.streamResponse(
        to: "Choose a retry strategy. Share overlapping requests, release after either settlement, and handle synchronous throws through promise deferral.",
        schema: schema, options: GenerationOptions(samplingMode: .greedy, maximumResponseTokens: 200))
    var started = false
    for try await partial in stream {
        if !started && (try? partial.content.value(Bool.self, forProperty: "reuse")) != nil {
            try emit("PARTIAL")
            started = true
            guard readLine() == "NEXT" else { exit(2) }
        }
        if let flags = try? choices.map({ try partial.content.value(Bool.self, forProperty: $0) }) {
            let mask = flags.enumerated().reduce(0) { $0 | ($1.element ? 1 << $1.offset : 0) }
            try emit(String(mask))
            guard readLine() == "DURABLE" else { exit(2) }
            exit(0)
        }
    }
    exit(2)
} catch { exit(2) }
