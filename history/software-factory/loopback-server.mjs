// Minimal pure-Node RFC 6455 loopback-only (127.0.0.1) Apron v11 test server for local interop checks.
// Binds strictly to 127.0.0.1, zero external network, zero dependencies.
import { createHash } from "node:crypto"
import { createServer } from "node:http"

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

function encodeFrame(opcode, payloadBuf) {
  const len = payloadBuf.length
  let header
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len])
  } else if (len < 65536) {
    header = Buffer.alloc(4)
    header[0] = 0x80 | opcode
    header[1] = 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x80 | opcode
    header[1] = 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }
  return Buffer.concat([header, payloadBuf])
}

function sendJson(socket, obj) {
  if (socket.destroyed) return
  socket.write(encodeFrame(0x1, Buffer.from(JSON.stringify(obj), "utf8")))
}

export async function startLoopbackApronServer() {
  const clients = new Set()
  const records = []
  let nextGuest = 0
  let nextLog = 100

  const server = createServer((_req, res) => {
    res.writeHead(426, { "Content-Type": "text/plain" })
    res.end("Upgrade Required")
  })

  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"]
    if (!key) {
      socket.destroy()
      return
    }
    const accept = createHash("sha1").update(key + WS_GUID).digest("base64")
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    )

    const client = { socket, user: null, buf: Buffer.alloc(0) }
    clients.add(client)

    // Apron v11 server greeting
    sendJson(socket, {
      method: "server",
      params: { apron: 11, auth: ["guest"], capabilities: ["rooms", "history", "edit", "reactions"] },
    })

    const handleMessage = (text) => {
      let frame
      try {
        frame = JSON.parse(text)
      } catch {
        return
      }
      const { id, method, params = {} } = frame
      if (method === "auth") {
        const userId = `guest_${++nextGuest}`
        client.user = { user_id: userId, name: params.name || userId }
        sendJson(socket, { id, result: { you: client.user } })
        return
      }
      if (!client.user) {
        sendJson(socket, { id, error: { code: -32001, message: "Unauthenticated" } })
        return
      }
      if (method === "room_list") {
        const members = [...clients].filter((c) => c.user).map((c) => c.user)
        const head = String(nextLog)
        sendJson(socket, {
          id,
          result: {
            joined: [
              {
                room_id: "general",
                log_id: "1",
                title: "General",
                latest_log_id: head,
                history_log_id: "1",
                members,
              },
            ],
            not_joined: [],
          },
        })
        return
      }
      if (method === "history") {
        const head = String(nextLog)
        sendJson(socket, {
          id,
          result: {
            rooms: [],
            messages: records,
            reactions: [],
            first_log_id: records[0]?.log_id ?? head,
            last_log_id: records.at(-1)?.log_id ?? head,
            latest_log_id: head,
            history_log_id: "1",
            more: false,
          },
        })
        return
      }
      if (method === "message") {
        const logId = String(++nextLog)
        const messageId = params.message_id || logId
        const roomId = params.room_id || "general"
        const record = {
          message_id: messageId,
          log_id: logId,
          room_id: roomId,
          from: client.user,
          ...(params.deleted ? { deleted: true } : { body: params.body }),
          ...(params.reply_to ? { reply_to: params.reply_to } : {}),
        }
        records.push(record)
        sendJson(socket, { id, result: { message_id: messageId, log_id: logId } })
        for (const peer of clients) {
          if (peer.user) sendJson(peer.socket, { method: "message", params: record })
        }
        return
      }
      sendJson(socket, { id, error: { code: -32601, message: "Unsupported method " + method } })
    }

    socket.on("data", (chunk) => {
      client.buf = Buffer.concat([client.buf, chunk])
      while (client.buf.length >= 2) {
        const b0 = client.buf[0]
        const b1 = client.buf[1]
        const opcode = b0 & 0x0f
        const masked = (b1 & 0x80) !== 0
        let len = b1 & 0x7f
        let offset = 2
        if (len === 126) {
          if (client.buf.length < 4) break
          len = client.buf.readUInt16BE(2)
          offset = 4
        } else if (len === 127) {
          if (client.buf.length < 10) break
          len = Number(client.buf.readBigUInt64BE(2))
          offset = 10
        }
        const maskLen = masked ? 4 : 0
        if (client.buf.length < offset + maskLen + len) break
        const payload = Buffer.alloc(len)
        if (masked) {
          const mask = client.buf.subarray(offset, offset + 4)
          const raw = client.buf.subarray(offset + 4, offset + 4 + len)
          for (let i = 0; i < len; i++) payload[i] = raw[i] ^ mask[i & 3]
        } else {
          client.buf.copy(payload, 0, offset, offset + len)
        }
        client.buf = client.buf.subarray(offset + maskLen + len)
        if (opcode === 0x1) handleMessage(payload.toString("utf8"))
        else if (opcode === 0x9) socket.write(encodeFrame(0xA, payload)) // pong
        else if (opcode === 0x8) socket.end(encodeFrame(0x8, Buffer.alloc(0))) // close
      }
    })

    socket.on("close", () => clients.delete(client))
    socket.on("error", () => clients.delete(client))
  })

  await new Promise((ok, fail) => {
    server.once("error", fail)
    server.listen(0, "127.0.0.1", ok)
  })
  const { port } = server.address()
  return {
    port,
    url: `ws://127.0.0.1:${port}/ws`,
    records,
    async close() {
      for (const c of clients) c.socket.destroy()
      await new Promise((ok) => server.close(ok))
    },
  }
}
