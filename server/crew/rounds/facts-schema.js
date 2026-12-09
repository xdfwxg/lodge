// 事实类型登记表：类型名 + 载荷版本。
// 事实一旦写下就不再改；版本只用来让未来的读法知道怎么解释旧事实。
// 未登记的类型不拒绝（前向兼容），但投影会忽略；重建只回放登记过且投影认得的类型。
import { FACT_EVENT_TYPES, PROJECTED_FACT_TYPES } from '../../../shared/round-events.js'

export const FACT_SCHEMA_VERSION = 1

export const FACT_TYPES = FACT_EVENT_TYPES
export { PROJECTED_FACT_TYPES }

export const factVersionOf = type => FACT_TYPES[String(type ?? '')] ?? FACT_SCHEMA_VERSION
