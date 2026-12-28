import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

it('sends a burst one group per event loop turn, with no requests of its own', async () => {
  const paths: string[] = []
  class Session extends EventEmitter {
    alpnProtocol = 'h2'
    ref() {}
    unref() {}
    request(headers: Record<string, string>) {
      paths.push(headers[':path'])
      const stream = Object.assign(new EventEmitter(), { resume() {} })
      queueMicrotask(() => {
        stream.emit('response', { ':status': 200 })
        stream.emit('end')
      })
      return stream
    }
  }
  const sessions: Session[] = []
  const connect = () => {
    sessions.push(new Session())
    return sessions.at(-1)
  }
  const replies: Array<[number, { status: number }]> = []
  const parentPort = Object.assign(new EventEmitter(), {
    postMessage: (items: typeof replies) => replies.push(...items),
  })
  const ready = new Int32Array(1)
  const workerData = { kedgePool: true, origin: 'https://example.invalid', healthPath: '/api/health', ready, index: 0 }
  const builtin = process.getBuiltinModule
  const getBuiltinModule = (id: string) =>
    id === 'node:http2'
      ? { connect, constants: { NGHTTP2_REFUSED_STREAM: 7 } }
      : id === 'node:worker_threads'
        ? { isMainThread: false, parentPort, workerData }
        : builtin(id)
  vi.stubGlobal('process', Object.create(process, { getBuiltinModule: { value: getBuiltinModule } }))
  await import('../worker')

  for (const session of sessions) session.emit('connect', session, {})
  expect(ready[0]).toBe(1)
  // Only the lookup for the next sandbox's host.
  expect(paths.splice(0)).toEqual(['/api/health'])

  for (const id of [1, 2, 3]) parentPort.emit('message', [[id, `/${id}`, 'GET', 'auth']])
  const turn = () => new Promise(resolve => setImmediate(resolve))
  const sent: string[][] = []
  for (let i = 0; i < 4; i++) {
    await turn()
    sent.push(paths.splice(0))
  }
  expect(sent.filter(group => group.length)).toEqual([['/1'], ['/2'], ['/3']])
  await vi.waitFor(() => expect(replies.map(([id, reply]) => [id, reply.status])).toEqual([[1, 200], [2, 200], [3, 200]]))
})
