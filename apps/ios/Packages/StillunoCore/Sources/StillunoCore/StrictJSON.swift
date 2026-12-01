import Foundation

/// Bounded syntax walk before Foundation decoding. Escaped spellings of the same
/// object key are duplicates too. Arrays and strings never create a key scope.
enum StrictJSON {
    static func object(_ data: Data, limit: Int) throws -> [String: Any] {
        guard !data.isEmpty, data.count <= limit else { throw ReleaseError.oversizedData }
        var scanner = Scanner(bytes: Array(data))
        try scanner.value(depth: 0)
        scanner.whitespace()
        guard scanner.index == scanner.bytes.count,
              let object = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { throw ReleaseError.invalidJSON }
        return object
    }

    static func keys(_ object: [String: Any], _ expected: Set<String>) throws {
        guard Set(object.keys) == expected else { throw ReleaseError.unexpectedFields }
    }

    private struct Scanner {
        let bytes: [UInt8]
        var index = 0

        mutating func whitespace() {
            while index < bytes.count && [9, 10, 13, 32].contains(bytes[index]) { index += 1 }
        }
        mutating func consume(_ byte: UInt8) throws {
            guard index < bytes.count, bytes[index] == byte else { throw ReleaseError.invalidJSON }
            index += 1
        }
        mutating func string() throws -> String {
            let start = index
            try consume(34)
            while index < bytes.count {
                let byte = bytes[index]
                index += 1
                if byte == 34 {
                    guard let value = try? JSONDecoder().decode(String.self, from: Data(bytes[start..<index]))
                    else { throw ReleaseError.invalidJSON }
                    return value
                }
                if byte == 92 {
                    guard index < bytes.count else { throw ReleaseError.invalidJSON }
                    index += 1
                } else if byte < 32 {
                    throw ReleaseError.invalidJSON
                }
            }
            throw ReleaseError.invalidJSON
        }
        mutating func value(depth: Int) throws {
            guard depth <= 12 else { throw ReleaseError.invalidJSON }
            whitespace()
            guard index < bytes.count else { throw ReleaseError.invalidJSON }
            switch bytes[index] {
            case 123:
                index += 1
                whitespace()
                if index < bytes.count && bytes[index] == 125 { index += 1; return }
                var keys = Set<String>()
                while true {
                    whitespace()
                    let key = try string()
                    guard keys.insert(key).inserted else { throw ReleaseError.duplicateKey }
                    whitespace()
                    try consume(58)
                    try value(depth: depth + 1)
                    whitespace()
                    guard index < bytes.count else { throw ReleaseError.invalidJSON }
                    if bytes[index] == 125 { index += 1; return }
                    try consume(44)
                }
            case 91:
                index += 1
                whitespace()
                if index < bytes.count && bytes[index] == 93 { index += 1; return }
                while true {
                    try value(depth: depth + 1)
                    whitespace()
                    guard index < bytes.count else { throw ReleaseError.invalidJSON }
                    if bytes[index] == 93 { index += 1; return }
                    try consume(44)
                }
            case 34:
                _ = try string()
            default:
                let start = index
                while index < bytes.count && ![9, 10, 13, 32, 44, 93, 125].contains(bytes[index]) { index += 1 }
                guard index > start else { throw ReleaseError.invalidJSON }
                // JSONSerialization below validates number and literal grammar.
            }
        }
    }
}
