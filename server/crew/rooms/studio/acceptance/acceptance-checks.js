// 平台跑过的契约检查进判定的唯一形状：签收靠这些字段证明检查绑住了这次改动。
export const acceptanceChecksOf = (acceptance = []) => (Array.isArray(acceptance) ? acceptance : [])
  .map(item => ({
    id: item.id,
    receiptId: item.receiptId ?? null,
    statement: item.statement,
    command: item.command,
    status: item.status,
    exit: item.exit,
    vacuous: item.vacuous === true,
    mutation: item.mutation ?? 'unknown',
  }))
