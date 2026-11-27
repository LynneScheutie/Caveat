import Foundation

enum MarketError: LocalizedError {
    case badURL
    case badResponse
    case decodeFailed
    case parseFailed

    var errorDescription: String? {
        switch self {
        case .badURL: return "行情地址无效"
        case .badResponse: return "行情服务无响应"
        case .decodeFailed: return "行情编码解析失败"
        case .parseFailed: return "行情数据格式异常"
        }
    }
}

/// A 股行情数据源（腾讯行情公开接口），全部走原生请求，避免网页跨域与 GBK 编码问题
final class Market {
    static let shared = Market()

    private let session: URLSession

    init() {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 8
        cfg.timeoutIntervalForResource = 14
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        cfg.httpAdditionalHeaders = [
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
            "Referer": "https://gu.qq.com/"
        ]
        session = URLSession(configuration: cfg)
    }

    // MARK: - 基础请求

    private func get(_ urlString: String, completion: @escaping (Result<Data, Error>) -> Void) {
        guard let url = URL(string: urlString) else { return completion(.failure(MarketError.badURL)) }
        session.dataTask(with: url) { data, _, error in
            if let error = error { return completion(.failure(error)) }
            guard let data = data, !data.isEmpty else { return completion(.failure(MarketError.badResponse)) }
            completion(.success(data))
        }.resume()
    }

    /// 腾讯行情是 GBK/GB18030，先试 UTF-8 再回落
    static func decodeText(_ data: Data) -> String? {
        if let s = String(data: data, encoding: .utf8) { return s }
        let cfEnc = CFStringEncodings.GB_18030_2000
        let enc = CFStringConvertEncodingToNSStringEncoding(CFStringEncoding(cfEnc.rawValue))
        return String(data: data, encoding: String.Encoding(rawValue: enc))
    }

    static func unescapeUnicode(_ s: String) -> String {
        guard s.contains("\\u") else { return s }
        var out = ""
        var chars = Array(s)
        var i = 0
        while i < chars.count {
            if chars[i] == "\\", i + 5 < chars.count, chars[i + 1] == "u" {
                let hex = String(chars[(i + 2)...(i + 5)])
                if let v = UInt32(hex, radix: 16), let scalar = Unicode.Scalar(v) {
                    out.append(Character(scalar))
                    i += 6
                    continue
                }
            }
            out.append(chars[i])
            i += 1
        }
        return out
    }

    // MARK: - 实时报价

    func fetchQuotes(_ codes: [String], completion: @escaping (Result<[[String: Any]], Error>) -> Void) {
        let list = codes.filter { $0.count >= 6 }.joined(separator: ",")
        guard !list.isEmpty else { return completion(.success([])) }
        get("https://qt.gtimg.cn/q=\(list)") { result in
            switch result {
            case .failure(let err):
                completion(.failure(err))
            case .success(let data):
                guard let text = Market.decodeText(data) else {
                    return completion(.failure(MarketError.decodeFailed))
                }
                var out: [[String: Any]] = []
                for raw in text.split(separator: ";") {
                    let line = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard let eq = line.firstIndex(of: "=") else { continue }
                    let key = String(line[line.startIndex..<eq]).trimmingCharacters(in: .whitespaces)
                    guard key.hasPrefix("v_") else { continue }
                    let code = String(key.dropFirst(2))
                    let body = String(line[line.index(after: eq)...])
                        .trimmingCharacters(in: CharacterSet(charactersIn: "\"\n\r "))
                    let f = body.components(separatedBy: "~")
                    guard f.count > 48 else { continue }

                    func num(_ idx: Int) -> Double {
                        idx < f.count ? (Double(f[idx]) ?? 0) : 0
                    }

                    let name = f[1]
                    guard !name.isEmpty else { continue }
                    out.append([
                        "code": code,
                        "name": name,
                        "price": num(3),
                        "prevClose": num(4),
                        "open": num(5),
                        "high": num(33),
                        "low": num(34),
                        "change": num(31),
                        "changePct": num(32),
                        "volume": num(36),
                        "amount": num(37),
                        "turnover": num(38),
                        "pe": num(39),
                        "pb": num(46),
                        "marketCap": num(45),
                        "limitUp": num(47),
                        "limitDown": num(48),
                        "bid1": num(9),
                        "ask1": num(19),
                        "time": f[30]
                    ])
                }
                guard !out.isEmpty else { return completion(.failure(MarketError.parseFailed)) }
                completion(.success(out))
            }
        }
    }

    // MARK: - K 线

    func fetchKline(code: String, period: String, count: Int,
                    completion: @escaping (Result<[[String: Any]], Error>) -> Void) {
        let p = ["day", "week", "month"].contains(period) ? period : "day"
        let n = max(30, min(600, count))
        let url = "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=\(code),\(p),,,\(n),qfq"
        get(url) { result in
            switch result {
            case .failure(let err):
                completion(.failure(err))
            case .success(let data):
                guard
                    let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                    let dataNode = root["data"] as? [String: Any],
                    let node = dataNode[code] as? [String: Any]
                else { return completion(.failure(MarketError.parseFailed)) }

                let raw = (node["qfq" + p] as? [[Any]]) ?? (node[p] as? [[Any]]) ?? []
                var out: [[String: Any]] = []
                out.reserveCapacity(raw.count)
                for row in raw {
                    guard row.count >= 6 else { continue }
                    func str(_ i: Int) -> String { i < row.count ? "\(row[i])" : "" }
                    func dbl(_ i: Int) -> Double { Double(str(i)) ?? 0 }
                    let t = str(0)
                    if t.isEmpty { continue }
                    out.append([
                        "t": t,
                        "o": dbl(1),
                        "c": dbl(2),
                        "h": dbl(3),
                        "l": dbl(4),
                        "v": dbl(5) * 100
                    ])
                }
                completion(.success(out))
            }
        }
    }

    // MARK: - 分时

    func fetchMinute(code: String, completion: @escaping (Result<[String: Any], Error>) -> Void) {
        let url = "https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=\(code)"
        get(url) { result in
            switch result {
            case .failure(let err):
                completion(.failure(err))
            case .success(let data):
                guard
                    let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                    let dataNode = root["data"] as? [String: Any],
                    let node = dataNode[code] as? [String: Any]
                else { return completion(.failure(MarketError.parseFailed)) }

                var prevClose = 0.0
                if let qt = node["qt"] as? [String: Any],
                   let arr = qt[code] as? [Any], arr.count > 4 {
                    prevClose = Double("\(arr[4])") ?? 0
                }

                var points: [[String: Any]] = []
                if let inner = node["data"] as? [String: Any],
                   let rows = inner["data"] as? [String] {
                    for row in rows {
                        let parts = row.split(separator: " ")
                        guard parts.count >= 3 else { continue }
                        let hhmm = String(parts[0])
                        guard hhmm.count == 4 else { continue }
                        let time = "\(hhmm.prefix(2)):\(hhmm.suffix(2))"
                        let price = Double(parts[1]) ?? 0
                        let vol = Double(parts[2]) ?? 0
                        let amt = parts.count > 3 ? (Double(parts[3]) ?? 0) : 0
                        let avg = vol > 0 ? amt / (vol * 100) : price
                        points.append(["t": time, "price": price, "avg": avg])
                    }
                }
                completion(.success(["points": points, "prevClose": prevClose]))
            }
        }
    }

    // MARK: - 搜索

    func search(_ keyword: String, completion: @escaping (Result<[[String: Any]], Error>) -> Void) {
        let kw = keyword.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !kw.isEmpty else { return completion(.success([])) }
        guard let encoded = kw.addingPercentEncoding(withAllowedCharacters: .alphanumerics) else {
            return completion(.success([]))
        }
        get("https://smartbox.gtimg.cn/s3/?v=2&q=\(encoded)&t=all") { result in
            switch result {
            case .failure(let err):
                completion(.failure(err))
            case .success(let data):
                guard var text = Market.decodeText(data) else {
                    return completion(.failure(MarketError.decodeFailed))
                }
                text = Market.unescapeUnicode(text)
                guard let first = text.firstIndex(of: "\""),
                      let last = text.lastIndex(of: "\""), first < last else {
                    return completion(.success([]))
                }
                let body = String(text[text.index(after: first)..<last])
                var out: [[String: Any]] = []
                for row in body.components(separatedBy: "^") {
                    let f = row.components(separatedBy: "~")
                    guard f.count >= 4 else { continue }
                    let market = f[0]
                    guard ["sh", "sz", "bj"].contains(market) else { continue }
                    let code = market + f[1]
                    guard code.count == 8 else { continue }
                    let type = f.count > 4 ? f[4] : ""
                    if type.contains("GP") || type.contains("ETF") || type == "ZS" || type.isEmpty {
                        out.append(["code": code, "name": f[2], "type": type])
                    }
                    if out.count >= 20 { break }
                }
                completion(.success(out))
            }
        }
    }
}
