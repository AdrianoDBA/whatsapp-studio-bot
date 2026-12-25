import EventKit
import Foundation

struct CalendarEventPayload: Encodable {
  let title: String
  let startIso: String
  let endIso: String?
  let startDateLocal: String
  let endDateLocal: String?
  let startTimeLocal: String?
  let endTimeLocal: String?
  let allDay: Bool
  let location: String?
  let calendarName: String
  let sourceName: String
  let notes: String?
}

struct StatusPayload: Encodable {
  let ok: Bool
  let status: String
  let calendarCount: Int
  let calendars: [String]
  let granted: Bool?
  let error: String?
}

struct RangePayload: Encodable {
  let ok: Bool
  let status: String
  let calendarCount: Int
  let calendars: [String]
  let events: [CalendarEventPayload]
  let error: String?
}

// Parse optional --out <filepath> anywhere in argv so LaunchServices `open -W -g -n` can collect output safely.
var rawArgs = Array(CommandLine.arguments.dropFirst())
var outputPath: String? = nil
if let outIdx = rawArgs.firstIndex(of: "--out"), outIdx + 1 < rawArgs.count {
  outputPath = rawArgs[outIdx + 1]
  rawArgs.remove(at: outIdx + 1)
  rawArgs.remove(at: outIdx)
}

func emitJSON<T: Encodable>(_ value: T) {
  let encoder = JSONEncoder()
  encoder.outputFormatting = []
  let text: String
  if let data = try? encoder.encode(value), let encoded = String(data: data, encoding: .utf8) {
    text = encoded
  } else {
    text = "{\"ok\":false,\"status\":\"error\",\"error\":\"Failed to encode JSON\"}"
  }

  if let path = outputPath, !path.isEmpty {
    let data = Data(text.utf8)
    FileManager.default.createFile(
      atPath: path,
      contents: data,
      attributes: [.posixPermissions: NSNumber(value: 0o600)]
    )
    return
  }

  print(text)
  fflush(stdout)
}

func currentStatusString() -> String {
  let status = EKEventStore.authorizationStatus(for: .event)
  if #available(macOS 14.0, *) {
    switch status {
    case .fullAccess:
      return "authorized"
    case .writeOnly:
      return "write_only"
    case .denied:
      return "denied"
    case .restricted:
      return "restricted"
    case .notDetermined:
      return "not_determined"
    @unknown default:
      return "error"
    }
  } else {
    switch status {
    case .authorized, .fullAccess:
      return "authorized"
    case .writeOnly:
      return "write_only"
    case .denied:
      return "denied"
    case .restricted:
      return "restricted"
    case .notDetermined:
      return "not_determined"
    @unknown default:
      return "error"
    }
  }
}

func calendarTitles(from store: EKEventStore) -> [String] {
  return store.calendars(for: .event)
    .map { "\($0.title) [\($0.source.title)]" }
    .sorted()
}

func parseLocalDate(_ iso: String, endOfDay: Bool) -> Date? {
  let parts = iso.split(separator: "-")
  guard parts.count == 3,
        let year = Int(parts[0]),
        let month = Int(parts[1]),
        let day = Int(parts[2]) else {
    return nil
  }
  var comps = DateComponents()
  comps.calendar = Calendar(identifier: .gregorian)
  comps.timeZone = TimeZone.current
  comps.year = year
  comps.month = month
  comps.day = day
  comps.hour = endOfDay ? 23 : 0
  comps.minute = endOfDay ? 59 : 0
  comps.second = endOfDay ? 59 : 0
  return comps.date
}

func formatLocalDate(_ date: Date) -> String {
  let cal = Calendar(identifier: .gregorian)
  let comps = cal.dateComponents(in: TimeZone.current, from: date)
  let y = comps.year ?? 1970
  let m = comps.month ?? 1
  let d = comps.day ?? 1
  return String(format: "%04d-%02d-%02d", y, m, d)
}

func formatLocalTime(_ date: Date) -> String {
  let cal = Calendar(identifier: .gregorian)
  let comps = cal.dateComponents(in: TimeZone.current, from: date)
  let h = comps.hour ?? 0
  let m = comps.minute ?? 0
  return String(format: "%02d:%02d", h, m)
}

let mode = rawArgs.first ?? "--status"
let store = EKEventStore()

if mode == "--status" {
  let statusStr = currentStatusString()
  let cals = statusStr == "authorized" ? calendarTitles(from: store) : []
  emitJSON(StatusPayload(
    ok: true,
    status: statusStr,
    calendarCount: cals.count,
    calendars: cals,
    granted: statusStr == "authorized",
    error: nil
  ))
  exit(0)
}

if mode == "--request-access" {
  var finished = false
  var grantedResult = false
  var errorMessage: String? = nil

  if #available(macOS 14.0, *) {
    store.requestFullAccessToEvents { granted, error in
      DispatchQueue.main.async {
        grantedResult = granted
        errorMessage = error?.localizedDescription
        finished = true
      }
    }
  } else {
    store.requestAccess(to: .event) { granted, error in
      DispatchQueue.main.async {
        grantedResult = granted
        errorMessage = error?.localizedDescription
        finished = true
      }
    }
  }

  // Pump the main RunLoop so macOS always presents the official EventKit dialog for .app bundles.
  let deadline = Date().addingTimeInterval(45)
  while !finished && Date() < deadline {
    RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.05))
  }

  let statusStr = currentStatusString()
  let isAuthorized = statusStr == "authorized" || grantedResult
  let freshStore = isAuthorized ? EKEventStore() : store
  let cals = isAuthorized ? calendarTitles(from: freshStore) : []

  if !finished {
    emitJSON(StatusPayload(
      ok: false,
      status: statusStr,
      calendarCount: cals.count,
      calendars: cals,
      granted: isAuthorized,
      error: "Timed out waiting for macOS Calendar permission dialog."
    ))
    exit(0)
  }

  emitJSON(StatusPayload(
    ok: true,
    status: statusStr,
    calendarCount: cals.count,
    calendars: cals,
    granted: isAuthorized,
    error: errorMessage
  ))
  exit(0)
}

if mode == "--range" {
  guard rawArgs.count >= 3 else {
    emitJSON(RangePayload(
      ok: false,
      status: "error",
      calendarCount: 0,
      calendars: [],
      events: [],
      error: "Usage: --range <YYYY-MM-DD> <YYYY-MM-DD> [--limit N]"
    ))
    exit(0)
  }

  let startArg = rawArgs[1]
  let endArg = rawArgs[2]
  var limit = 500
  if let limitIdx = rawArgs.firstIndex(of: "--limit"), limitIdx + 1 < rawArgs.count,
     let parsedLimit = Int(rawArgs[limitIdx + 1]), parsedLimit > 0 {
    limit = min(parsedLimit, 2000)
  }

  let statusStr = currentStatusString()
  guard statusStr == "authorized" else {
    emitJSON(RangePayload(
      ok: false,
      status: statusStr,
      calendarCount: 0,
      calendars: [],
      events: [],
      error: nil
    ))
    exit(0)
  }

  guard var startDate = parseLocalDate(startArg, endOfDay: false),
        var endDate = parseLocalDate(endArg, endOfDay: true) else {
    emitJSON(RangePayload(
      ok: false,
      status: "error",
      calendarCount: 0,
      calendars: [],
      events: [],
      error: "Invalid date format. Expected YYYY-MM-DD."
    ))
    exit(0)
  }

  if startDate > endDate {
    let tmp = startDate
    startDate = endDate
    endDate = tmp
  }

  // Clamp maximum span to 735 days (~2 years).
  let maxSeconds: TimeInterval = 735 * 86_400
  if endDate.timeIntervalSince(startDate) > maxSeconds {
    endDate = startDate.addingTimeInterval(maxSeconds)
  }

  let cals = calendarTitles(from: store)
  let isoFormatter = ISO8601DateFormatter()
  isoFormatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]

  // Chunk ranges larger than 365 days into 1-year windows (EventKit best practice).
  let chunkSeconds: TimeInterval = 365 * 86_400
  var cursor = startDate
  var seenKeys = Set<String>()
  var collected: [EKEvent] = []

  while cursor <= endDate {
    let chunkEnd = min(endDate, cursor.addingTimeInterval(chunkSeconds))
    let predicate = store.predicateForEvents(withStart: cursor, end: chunkEnd, calendars: nil)
    let matches = store.events(matching: predicate)
    for ev in matches {
      let uid = ev.eventIdentifier ?? ""
      let occKey = "\(uid)|\(ev.startDate.timeIntervalSince1970)|\(ev.title ?? "")"
      if seenKeys.contains(occKey) { continue }
      seenKeys.insert(occKey)
      collected.append(ev)
    }
    if chunkEnd >= endDate { break }
    cursor = chunkEnd.addingTimeInterval(1)
  }

  collected.sort { lhs, rhs in
    if lhs.startDate != rhs.startDate {
      return lhs.startDate < rhs.startDate
    }
    return (lhs.title ?? "").localizedCaseInsensitiveCompare(rhs.title ?? "") == .orderedAscending
  }

  let payloadEvents: [CalendarEventPayload] = collected.prefix(limit).compactMap { ev in
    let rawTitle = (ev.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard !rawTitle.isEmpty else { return nil }
    let title = String(rawTitle.prefix(160))
    let startIso = isoFormatter.string(from: ev.startDate)
    let endIso = ev.endDate != nil ? isoFormatter.string(from: ev.endDate) : nil
    let allDay = ev.isAllDay
    let rawLoc = (ev.location ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let loc = rawLoc.isEmpty ? nil : String(rawLoc.prefix(200))
    let rawNotes = (ev.notes ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let notes = rawNotes.isEmpty ? nil : String(rawNotes.prefix(300))
    let calName = String((ev.calendar?.title ?? "Calendário").prefix(80))
    let srcName = String((ev.calendar?.source?.title ?? "Mac").prefix(80))

    return CalendarEventPayload(
      title: title,
      startIso: startIso,
      endIso: endIso,
      startDateLocal: formatLocalDate(ev.startDate),
      endDateLocal: ev.endDate != nil ? formatLocalDate(ev.endDate) : nil,
      startTimeLocal: allDay ? nil : formatLocalTime(ev.startDate),
      endTimeLocal: allDay ? nil : (ev.endDate != nil ? formatLocalTime(ev.endDate) : nil),
      allDay: allDay,
      location: loc,
      calendarName: calName,
      sourceName: srcName,
      notes: notes
    )
  }

  emitJSON(RangePayload(
    ok: true,
    status: "authorized",
    calendarCount: cals.count,
    calendars: cals,
    events: payloadEvents,
    error: nil
  ))
  exit(0)
}

emitJSON(StatusPayload(
  ok: false,
  status: "error",
  calendarCount: 0,
  calendars: [],
  granted: false,
  error: "Unknown flag: \(mode). Use --status, --request-access, or --range."
))
exit(0)
