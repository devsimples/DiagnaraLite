import { dropLineNumbers, type FrameRules } from './types'

/** `at pkg.Class.method(File.java:12)`, `(<generated>)`, `(Unknown Source)` or `(Native Method)`. */
const JVM_FRAME = /^at\s+[\w$.\/<>-]+\((?:[\w$.-]+\.(?:java|kt|scala|groovy)(?::\d+)?|<generated>|Unknown Source|Native Method)\)\s*$/

/** Classes generated at run time get a random or counter suffix that differs per instance and per deploy. */
const GENERATED_NAMES: [RegExp, string][] = [
  // Spring CGLIB proxies: Foo$$EnhancerBySpringCGLIB$$b835ea08, Foo$$FastClassBySpringCGLIB$$1a2b, Foo$$SpringCGLIB$$0
  [/\$\$(\w*?SpringCGLIB)\$\$\w+/g, '$$$$$1'],
  [/\$HibernateProxy\$\w+/g, '$HibernateProxy'],
  [/\$ByteBuddy\$\w+/g, '$ByteBuddy'],
  [/_\$\$_jvst\w+/g, '_$$$$_jvst'],
  [/\bjdk\.proxy\d+\./g, 'jdk.proxy.'],
  [/\$Proxy\d+/g, '$Proxy'],
  [/\b(Generated(?:Serialization)?(?:Method|Constructor)Accessor)\d+/g, '$1'],
  // Lambdas: Foo$$Lambda$1234/0x0000000800c1e840
  [/\$\$Lambda\$[\w/$.]+/g, '$$$$Lambda']
]

const GENERATED_FRAME = /SpringCGLIB|\$HibernateProxy|\$ByteBuddy|_\$\$_jvst|\$Proxy\b|Generated\w*Accessor|\(<generated>\)/

const FRAMEWORK_PACKAGES = [
  'java.',
  'javax.',
  'jakarta.',
  'jdk.',
  'sun.',
  'com.sun.',
  'kotlin.',
  'kotlinx.',
  'scala.',
  'groovy.',
  'org.springframework.',
  'org.apache.',
  'org.hibernate.',
  'org.postgresql.',
  'com.zaxxer.',
  'com.fasterxml.',
  'ch.qos.logback.',
  'org.slf4j.',
  'io.micrometer.',
  'io.netty.',
  'io.grpc.',
  'reactor.',
  'okhttp3.',
  'feign.',
  'com.amazonaws.',
  'software.amazon.'
]
const FRAMEWORK_FRAME = new RegExp(`^at\\s+(?:[\\w.]+\\/)?(?:${FRAMEWORK_PACKAGES.map((p) => p.replace(/\./g, '\\.')).join('|')})`)

/** Java, Kotlin and other JVM languages. */
export const jvmRules: FrameRules = {
  runtime: 'jvm',
  matches: (frame) => JVM_FRAME.test(frame.trim()),
  normalize: (frame) => GENERATED_NAMES.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), dropLineNumbers(frame)),
  isFramework: (frame) => FRAMEWORK_FRAME.test(frame),
  isGenerated: (frame) => GENERATED_FRAME.test(frame)
}
