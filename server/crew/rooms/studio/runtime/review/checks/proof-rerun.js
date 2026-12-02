import { INTERNAL_PROMPT_MARKER } from '../../../../../internal-prompts.js'
import { memberDisplayName } from '../../../../../members/labels.js'
import { verificationProofOf } from '../../../acceptance/verification-proof.js'

// PASS 之前，验收员这一回合至少要读一个改动文件、或跑一条检查——这是 Lodge.md 的承诺。
// 有证明的步骤也一样：平台在自己的副本里跑过证明是佐证（proof-facts 那条会用它改判），
// 不能代替验收员亲手看一眼；重跑副作用仍然归平台，这里只认读和跑。
export const proofRerunCheck = ({ pending, judgment, calls, room, memberId }) => {
  if (judgment === null || judgment === undefined || judgment.decision !== 'pass') return null
  const proof = verificationProofOf(calls, { changedFiles: pending.changedFiles, requiredEntries: [] })
  if (proof.ok) return null
  const name = memberDisplayName(room, memberId)
  return {
    flag: 'proofNudged',
    nudge: [
      'PASS 之前要先亲手验过：至少读一个这次改动的文件，或跑一条检查。',
      ...(proof.files.length === 0 ? [] : [`这次改动的文件：${proof.files.slice(0, 20).join('、')}。`]),
      INTERNAL_PROMPT_MARKER,
    ].join('\n'),
    expire: `${name} 的判定没有亲手验过，这一轮仍未通过。`,
  }
}
