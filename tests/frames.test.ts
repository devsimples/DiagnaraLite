import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { normalizeFrame, pickFrames, runtimeOf } from '../src/main/dedup/frames'

// Frames shaped like real Spring CGLIB proxies seen in production.
const PROXY_A = 'at com.example.shop.controller.v1.order.OrderControllerV1$$EnhancerBySpringCGLIB$$b835ea08.getOrder(<generated>)'
const PROXY_B = 'at com.example.shop.controller.v1.order.OrderControllerV1$$EnhancerBySpringCGLIB$$6eb4d89c.getOrder(<generated>)'
const CONTROLLER = 'at com.example.shop.controller.v1.order.OrderControllerV1.getOrder(OrderControllerV1.java:88)'

describe('runtime detection', () => {
  it('recognizes JVM and Node.js frames, and leaves the rest to the generic rules', () => {
    expect(runtimeOf(CONTROLLER)).toBe('jvm')
    expect(runtimeOf(PROXY_A)).toBe('jvm')
    expect(runtimeOf('at java.base/java.lang.Thread.run(Thread.java:833)')).toBe('jvm')
    expect(runtimeOf('at OrderService.place (/app/dist/orders/service.js:41:13)')).toBe('node')
    expect(runtimeOf('at async Promise.all (index 0)')).toBe('node')
    expect(runtimeOf('at node:internal/process/task_queues:95:5')).toBe('node')
    expect(runtimeOf('File "/app/orders.py", line 12, in place')).toBe('generic')
  })
})

describe('JVM frames', () => {
  it('removes the random part of Spring CGLIB proxies, so every instance and deploy look the same', () => {
    expect(normalizeFrame(PROXY_A)).toBe(normalizeFrame(PROXY_B))
    expect(normalizeFrame('at com.acme.Api$$SpringCGLIB$$0.call(<generated>)')).toBe(normalizeFrame('at com.acme.Api$$SpringCGLIB$$3.call(<generated>)'))
  })

  it('removes the random part of other generated classes', () => {
    const same = (a: string, b: string) => expect(normalizeFrame(a)).toBe(normalizeFrame(b))
    same('at com.acme.Order$HibernateProxy$Kd8sQ1x.getId(Unknown Source)', 'at com.acme.Order$HibernateProxy$Zz01aa9.getId(Unknown Source)')
    same('at com.acme.Repo$ByteBuddy$a1B2c3.find(Unknown Source)', 'at com.acme.Repo$ByteBuddy$Q9w8e7.find(Unknown Source)')
    same('at jdk.proxy2.$Proxy187.save(Unknown Source)', 'at jdk.proxy3.$Proxy201.save(Unknown Source)')
    same('at jdk.internal.reflect.GeneratedMethodAccessor412.invoke(Unknown Source)', 'at jdk.internal.reflect.GeneratedMethodAccessor7.invoke(Unknown Source)')
    same('at com.acme.Foo$$Lambda$1234/0x0000000800c1e840.apply(Unknown Source)', 'at com.acme.Foo$$Lambda$99/0x0000000800aa0000.apply(Unknown Source)')
  })

  it('drops line numbers and keeps ordinary frames unchanged otherwise', () => {
    expect(normalizeFrame(CONTROLLER)).toBe('at com.example.shop.controller.v1.order.OrderControllerV1.getOrder(OrderControllerV1.java)')
  })

  it('skips generated proxy frames and picks the real code behind them', () => {
    const stack = ['at org.springframework.aop.framework.CglibAopProxy.intercept(CglibAopProxy.java:704)', PROXY_A, CONTROLLER, 'at org.hibernate.engine.jdbc.spi.SqlExceptionHelper.convert(SqlExceptionHelper.java:56)']
    expect(pickFrames(stack, 3)).toEqual([normalizeFrame(CONTROLLER)])
  })

  it('treats common libraries as framework code', () => {
    const stack = ['at org.hibernate.loader.Loader.doQuery(Loader.java:1)', 'at com.zaxxer.hikari.pool.ProxyStatement.execute(ProxyStatement.java:2)', 'at com.example.shop.repo.Items.find(Items.java:3)']
    expect(pickFrames(stack, 1)).toEqual(['at com.example.shop.repo.Items.find(Items.java)'])
  })
})

describe('Node.js frames', () => {
  it('drops line and column numbers and the deploy path before src, dist, build, lib or out', () => {
    expect(normalizeFrame('at OrderService.place (/srv/releases/20261120-1/dist/orders/service.js:41:13)')).toBe('at OrderService.place (dist/orders/service.js)')
    expect(normalizeFrame('at handler (file:///app/src/routes/orders.mjs:10:5)')).toBe('at handler (src/routes/orders.mjs)')
    expect(normalizeFrame('at /app/dist/server.js:120:7')).toBe('at dist/server.js')
  })

  it('removes build hashes from file names and the async marker', () => {
    expect(normalizeFrame('at render (/app/dist/assets/index-DjXCkPQh.js:3:99)')).toBe(normalizeFrame('at render (/app/dist/assets/index-Ab12CdEf.js:3:12)'))
    expect(normalizeFrame('at main.3f9a1c2b.js:1:2')).toBe('at main.js')
    expect(normalizeFrame('at async OrderService.place (/app/dist/orders/service.js:41:13)')).toBe('at OrderService.place (dist/orders/service.js)')
  })

  it('keeps real file names that only look like words', () => {
    expect(normalizeFrame('at go (/app/dist/order-handlers.js:1:1)')).toBe('at go (dist/order-handlers.js)')
    expect(normalizeFrame('at go (/app/dist/views/Page-UserList.js:1:1)')).toBe('at go (dist/views/Page-UserList.js)')
  })

  it('treats node internals and dependencies as framework code', () => {
    const stack = [
      'at Layer.handle [as handle_request] (/app/node_modules/express/lib/router/layer.js:95:5)',
      'at process.processTicksAndRejections (node:internal/process/task_queues:95:5)',
      'at new Promise (<anonymous>)',
      'at OrderService.place (/app/dist/orders/service.js:41:13)'
    ]
    expect(pickFrames(stack, 3)).toEqual(['at OrderService.place (dist/orders/service.js)'])
  })
})

describe('any runtime', () => {
  it('falls back to the first frames when all are framework code', () => {
    expect(pickFrames(['at java.lang.Thread.run(Thread.java:1)'], 3)).toEqual(['at java.lang.Thread.run(Thread.java)'])
  })

  it('normalizing twice changes nothing', () => {
    fc.assert(fc.property(fc.string({ maxLength: 200 }), (s) => normalizeFrame(normalizeFrame(s)) === normalizeFrame(s)))
    for (const f of [PROXY_A, CONTROLLER, 'at OrderService.place (/srv/releases/1/dist/orders/service.js:41:13)', 'at async x (/app/dist/assets/index-DjXCkPQh.js:3:99)']) {
      expect(normalizeFrame(normalizeFrame(f))).toBe(normalizeFrame(f))
    }
  })

  it('never returns more than asked', () => {
    fc.assert(
      fc.property(fc.array(fc.string({ maxLength: 60 }), { maxLength: 20 }), fc.integer({ min: 0, max: 5 }), (stack, n) => pickFrames(stack, n).length <= n)
    )
  })
})
