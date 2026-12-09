import assert from 'node:assert/strict'
import test from 'node:test'
import { taskPackageOf } from '../../../task-package.js'
import { verifierPromptOf } from './review-prompts.js'

const room = {
  id: 'room-1',
  roomType: 'studio',
  goal: '把导出按钮做出来',
  plan: { done: ['导出按钮能用'] },
  stages: [{ title: '实现', kind: 'deliverable', state: 'active', deliverable: '导出按钮能用' }],
  members: [{ id: 'v', name: '验收员', role: 'verifier', body: { capabilities: { images: true } } }],
  worktrees: { v: '/tmp/worktree' },
}

test('a large diff keeps its beginning and tells the verifier to read the rest by file', () => {
  const changedFiles = Array.from({ length: 201 }, (_, index) => `src/file-${index}.js`)
  const diff = `diff --git a/src/file-0.js b/src/file-0.js\n${'+line\n'.repeat(8000)}TAIL-MARKER`
  const prompt = verifierPromptOf({
    room,
    stage: room.stages[0],
    stageIndex: 0,
    verifier: 'v',
    targets: ['v'],
    ids: ['v'],
    evidence: { id: 'e1' },
    meta: {
      diff,
      changedFiles,
      proof: { entry: 'npm test', status: 'failed', exit: 1, output: '1 failing' },
    },
    messages: [],
  })
  assert.match(prompt, /^.*diff --git a\/src\/file-0\.js/s)
  assert.match(prompt, /后面还有 \d+ 个字符没有放进提示/)
  assert.match(prompt, /按文件读全文/)
  assert.doesNotMatch(prompt, /TAIL-MARKER/)
  assert.match(prompt, /还有 1 个文件没有列出/)
  assert.match(prompt, /在 coverage 里逐条给结论/)
  assert.match(prompt, /通过之前必须亲手验过/)
  assert.match(prompt, /平台执行了执行官交回的证明/)
  assert.match(prompt, /入口：npm test/)
  assert.match(prompt, /状态：跑红 · 退出码 1/)
  assert.match(prompt, /1 failing/)
})

test('the verifier sees the extra commands the delivery ran', () => {
  const prompt = verifierPromptOf({
    room,
    stage: room.stages[0],
    stageIndex: 0,
    verifier: 'v',
    targets: ['v'],
    ids: ['v'],
    evidence: { id: 'e1' },
    meta: {
      proof: {
        status: 'verified',
        entry: 'npm test',
        entries: [{ file: 'lodge-proof.json', entry: 'npm test', status: 'verified', baseline: 'failed' }],
        steps: [{ run: 'node test/export.test.js', status: 'verified' }],
      },
    },
    messages: [],
  })
  assert.match(prompt, /交付额外写的命令/)
  assert.match(prompt, /node test\/export\.test\.js · verified/)
  // 要求有没有被覆盖由验收员自己的覆盖表负责，平台不再从证明里读条款。
  assert.doesNotMatch(prompt, /没有对应的 step/)
})

test('the verifier reads the self-check proof from its receipts', () => {
  const prompt = verifierPromptOf({
    room,
    stage: room.stages[0],
    stageIndex: 0,
    verifier: 'v',
    targets: ['v'],
    ids: ['v'],
    evidence: { id: 'e1' },
    meta: { proof: null },
    proofReceipts: [{
      id: 'cr-1',
      clauseIds: [],
      origin: 'delivered',
      kind: 'command',
      phase: 'self-check',
      command: 'node verify.mjs',
      status: 'passed',
      baselineStatus: 'failed',
      output: 'all green',
    }, {
      id: 'cr-2',
      clauseIds: ['c1'],
      origin: 'delivered',
      phase: 'self-check',
      command: 'npm test',
      status: 'passed',
    }],
    messages: [],
  })
  assert.match(prompt, /平台执行了执行官交回的证明/)
  assert.match(prompt, /入口：node verify\.mjs/)
  assert.match(prompt, /状态：通过 · 改动前：跑红/)
  assert.match(prompt, /交付额外写的命令/)
  assert.match(prompt, /npm test · 通过/)
  assert.match(prompt, /all green/)
})

test('the verifier renders the handed task package, not the room it came from', () => {
  const pkg = taskPackageOf({
    room: {
      ...room,
      goal: '房间里的目标',
      plan: {
        done: ['房间里的完成条件'],
        contract: {
          revision: 1,
          outcomes: [{ id: 'c1', statement: '房间里的要求', observable: '看到' }],
          boundaries: ['房间里的边界'],
        },
      },
    },
    memberId: 'v',
    messages: [],
  })
  const handed = {
    ...pkg,
    goal: '包里的目标',
    done: ['包里的完成条件'],
    constraints: ['包里的约束'],
    stage: { ...pkg.stage, deliverable: '包里的交付物' },
    contract: { ...pkg.contract, boundaries: ['包里的边界'] },
  }
  const prompt = verifierPromptOf({
    room: {
      ...room,
      goal: '房间里的目标',
      plan: {
        done: ['房间里的完成条件'],
        contract: { revision: 1, outcomes: [], boundaries: ['房间里的边界'] },
      },
    },
    stage: room.stages[0],
    stageIndex: 0,
    verifier: 'v',
    evidence: { id: 'e1' },
    meta: {},
    messages: [],
    task: handed,
  })
  assert.match(prompt, /包里的目标/)
  assert.match(prompt, /包里的完成条件/)
  assert.match(prompt, /包里的约束/)
  assert.match(prompt, /包里的交付物/)
  assert.match(prompt, /包里的边界/)
  assert.doesNotMatch(prompt, /房间里的目标/)
  assert.doesNotMatch(prompt, /房间里的完成条件/)
})

test('contract examples reach the verifier even when the platform check passed', () => {
  const contractRoom = {
    ...room,
    plan: {
      done: ['导出按钮能用'],
      contract: {
        version: 1,
        outcomes: [{
          id: 'c3',
          statement: '去掉字母、数字、- 和中文以外的字符',
          observable: '非法字符不出现',
          acceptance: {
            kind: 'evidence',
            examples: [{ input: "slugify('a_b+c')", expect: "'abc'" }],
          },
        }],
      },
    },
  }
  const prompt = verifierPromptOf({
    room: contractRoom,
    stage: contractRoom.stages[0],
    stageIndex: 0,
    verifier: 'v',
    targets: ['v'],
    ids: ['v'],
    evidence: { id: 'e1' },
    meta: {},
    messages: [],
    acceptance: [{
      id: 'c3',
      status: 'passed',
      exit: 0,
      vacuous: true,
      mutation: 'killed',
      // 真实检查带着契约例子；例子是期望不是命令，平台没跑过它。
      examples: [{ input: "slugify('a_b+c')", expect: "'abc'" }],
    }],
  })
  assert.match(prompt, /a_b\+c/)
  assert.match(prompt, /'abc'/)
  assert.match(prompt, /契约给的期望/)
  assert.match(prompt, /需要你亲手核对/)
})

test('the contract boundaries, non-goals and assumptions reach the verifier too', () => {
  const contractRoom = {
    ...room,
    plan: {
      done: ['导出按钮能用'],
      contract: {
        version: 1,
        outcomes: [{ id: 'export', statement: '导出按钮能用', observable: '点击后下载文件' }],
        boundaries: ['不改接口'],
        nonGoals: ['不加批量导出'],
        assumptions: ['浏览器支持下载'],
      },
    },
  }
  const prompt = verifierPromptOf({
    room: contractRoom,
    stage: contractRoom.stages[0],
    stageIndex: 0,
    verifier: 'v',
    targets: ['v'],
    ids: ['v'],
    evidence: { id: 'e1' },
    meta: {},
    messages: [],
  })
  assert.match(prompt, /契约边界：[\s\S]*不改接口/)
  assert.match(prompt, /契约里不做：[\s\S]*不加批量导出/)
  assert.match(prompt, /契约假设：[\s\S]*浏览器支持下载/)
  assert.match(prompt, /例子与要求原话冲突时，以要求原话为准/)
  assert.match(prompt, /不能拿例子当通过理由/)
  // 契约自己矛盾走单独的路：交给规划师，不派执行官重做。
  assert.match(prompt, /contractConflicts（哪两条、为什么不能同时成立）/)
})

test('the platform-run contract checks and their failure output reach the verifier', () => {
  const prompt = verifierPromptOf({
    room,
    stage: room.stages[0],
    stageIndex: 0,
    verifier: 'v',
    targets: ['v'],
    ids: ['v'],
    evidence: { id: 'e1' },
    meta: {},
    messages: [],
    acceptance: [
      { id: 'slug', command: 'node check.mjs', status: 'failed', exit: 1, output: '你好，世界 → 你好-世界' },
      { id: 'run', command: 'npm test', status: 'passed', exit: 0, output: '' },
      { id: 'weak', command: 'test -f a', status: 'passed', exit: 0, output: '', vacuous: true },
      { id: 'survived', command: 'node survived.mjs', status: 'passed', exit: 0, output: '', mutation: 'survived' },
      { id: 'killed', command: 'node killed.mjs', status: 'passed', exit: 0, output: '', mutation: 'killed' },
    ],
  })
  assert.match(prompt, /验收检查已经由平台在交付副本里跑过/)
  assert.match(prompt, /node check\.mjs · 没跑绿 · 退出码 1/)
  assert.match(prompt, /你好，世界 → 你好-世界/)
  assert.match(prompt, /test -f a · 跑绿了 · 退出码 0 · 改动前也绿/)
  assert.match(prompt, /node survived\.mjs · 跑绿了 · 退出码 0 · 把实现退回后仍绿/)
  assert.match(prompt, /node killed\.mjs · 跑绿了 · 退出码 0 · 把实现退回后会红/)
  // 规划师的期望不再由平台执行：prompt 只把执行官的检查事实交给验收员。
  assert.match(prompt, /任何一条没跑绿，判通过会被平台直接改判退回/)
})

test('a human decision is shared with the verifier, even in a blind review', () => {
  const decidedRoom = {
    ...room,
    pendingDecision: {
      status: 'answered',
      answer: { optionId: 'a' },
      options: [{ id: 'a', title: '只做导出' }, { id: 'b', title: '连导入一起做' }],
    },
  }
  const prompt = verifierPromptOf({
    room: decidedRoom,
    stage: decidedRoom.stages[0],
    stageIndex: 0,
    verifier: 'v',
    targets: ['v'],
    ids: ['v'],
    evidence: { id: 'e1' },
    meta: {},
    messages: [],
  })
  assert.match(prompt, /用户已经拍板：只做导出/)
})

test('a preserve stage tells the verifier the falsify must be green on both sides', () => {
  const preserveRoom = {
    ...room,
    stages: [{ ...room.stages[0], behavior: 'preserve' }],
  }
  const prompt = verifierPromptOf({
    room: preserveRoom,
    stage: preserveRoom.stages[0],
    stageIndex: 0,
    verifier: 'v',
    targets: ['v'],
    ids: ['v'],
    evidence: { id: 'e1' },
    meta: {},
    messages: [],
  })
  assert.match(prompt, /保持原有行为/)
  assert.match(prompt, /两边都绿/)
  assert.doesNotMatch(prompt, /它要在改动前的版本上失败/)
})

test('a long proof entry reaches the verifier whole, not cut into a broken command', () => {
  const entry = `node -e '${'x'.repeat(900)}' && npm test`
  const prompt = verifierPromptOf({
    room,
    stage: room.stages[0],
    stageIndex: 0,
    verifier: 'v',
    targets: ['v'],
    ids: ['v'],
    evidence: { id: 'e1' },
    meta: { proof: { entry, status: 'verified', exit: 0, output: 'ok' } },
    messages: [],
  })
  assert.ok(prompt.includes(entry))
  assert.match(prompt, /submit_work 里交回的命令，平台在复核副本里重跑/)
})


test('the verifier derives cases from the goal and treats delivered tests as the object under review', () => {
  const prompt = verifierPromptOf({
    room: { id: 'room-1', goal: '把 X 去掉', members: [] },
    stage: { title: 'impl', kind: 'deliverable' },
    stageIndex: 0,
    verifier: { id: 'verifier', name: '验收员' },
    messages: [],
    evidence: { id: 'e1', meta: { kind: 'result', diff: '' } },
    calls: [],
    shots: [],
  })
  assert.match(prompt, /全绿不能当通过理由/)
  assert.match(prompt, /目标说“去掉 X”/)
})

test('an unsupported proof is handed to the verifier instead of being treated as a command', () => {
  const prompt = verifierPromptOf({
    room,
    stage: room.stages[0],
    stageIndex: 0,
    verifier: 'v',
    targets: ['v'],
    ids: ['v'],
    evidence: { id: 'e1' },
    meta: { proof: { status: 'unsupported', kind: 'visual', summary: '截图在附件里' } },
    messages: [],
  })
  assert.match(prompt, /平台不执行/)
  assert.match(prompt, /交给你或人判断/)
})

test('the verifier sees the round position and earlier rejections without the execution chat', () => {
  const withStages = {
    ...room,
    stages: [
      { title: '对齐', spine: true, state: 'passed' },
      { title: '实现', kind: 'deliverable', state: 'active', deliverable: '导出按钮能用' },
      { title: '收尾', spine: true, state: 'pending' },
    ],
  }
  const prompt = verifierPromptOf({
    room: withStages,
    stage: withStages.stages[1],
    stageIndex: 1,
    verifier: 'v',
    evidence: { id: 'e1', meta: {} },
    meta: {},
    messages: [{ id: 'r1', kind: 'rework', meta: { stage: 1, note: '下划线被当成连接符' } }],
  })
  assert.match(prompt, /整轮阶段：对齐（已过）；第 1 步「实现」；收尾/)
  assert.match(prompt, /之前的退回（事实，不含执行对话）/)
  assert.match(prompt, /下划线被当成连接符/)
})

test('an html preview is described as the first screen, not the whole page', () => {
  const prompt = verifierPromptOf({
    room,
    stage: room.stages[0],
    stageIndex: 0,
    verifier: 'v',
    targets: ['v'],
    ids: ['v'],
    evidence: { id: 'e1' },
    meta: { diff: '', changedFiles: [] },
    messages: [],
    shots: [{ path: '/tmp/attachments/page.png', name: 'page.png', label: 'out/page.html' }],
  })
  assert.match(prompt, /HTML 图是 1200×900 的首屏，不是整页/)
})

test('a bottom-screen preview is named instead of pretending the page fits one screen', () => {
  const prompt = verifierPromptOf({
    room,
    stage: room.stages[0],
    stageIndex: 0,
    verifier: 'v',
    targets: ['v'],
    ids: ['v'],
    evidence: { id: 'e1' },
    meta: { diff: '', changedFiles: [] },
    messages: [],
    shots: [
      { path: '/tmp/attachments/page.png', name: 'page.png', label: 'out/page.html' },
      { path: '/tmp/attachments/bottom.png', name: 'bottom.png', label: 'out/page.html', view: 'bottom' },
    ],
  })
  assert.match(prompt, /一张首屏、一张页底/)
})

test('prompt variants remove coaching but keep facts and the verdict format', () => {
  const base = {
    room,
    stage: room.stages[0],
    stageIndex: 0,
    verifier: 'v',
    targets: ['v'],
    ids: ['v'],
    evidence: { id: 'e1' },
    meta: { diff: '', changedFiles: [] },
    messages: [],
  }
  const full = verifierPromptOf({ ...base, variant: 'full' })
  const domain = verifierPromptOf({ ...base, variant: 'domain' })
  const minimal = verifierPromptOf({ ...base, variant: 'minimal' })
  // 三种变体都保留任务事实和判定格式。
  for (const prompt of [full, domain, minimal]) {
    assert.match(prompt, /房间目标（整轮方向）：把导出按钮做出来/)
    assert.match(prompt, /如果工具列表里有 submit_verdict/)
  }
  // domain 去掉通用复核教练，minimal 再去掉任务级帮助。
  assert.match(full, /通过之前必须亲手验过/)
  assert.doesNotMatch(domain, /通过之前必须亲手验过/)
  assert.match(domain, /通过还要带至少一条 falsify/)
  assert.doesNotMatch(minimal, /通过还要带至少一条 falsify/)
})

test('input reference images are called out so they are not mistaken for the delivery', () => {
  const prompt = verifierPromptOf({
    room,
    stage: room.stages[0],
    stageIndex: 0,
    verifier: 'v',
    targets: ['v'],
    ids: ['v'],
    evidence: { id: 'e1' },
    meta: { diff: '', changedFiles: [] },
    messages: [],
    shots: [
      { path: '/tmp/attachments/in.png', name: 'in.png', label: '输入 · assets/ref.png', reference: true },
      { path: '/tmp/attachments/out.png', name: 'out.png', label: 'out/page.html' },
    ],
  })
  assert.match(prompt, /先附的 1 张是任务给定的输入参考图/)
  assert.match(prompt, /输入 · assets\/ref\.png/)
})

test('a checked-blind verifier gets the pixel numbers, not image tags it cannot see', () => {
  const blindRoom = {
    ...room,
    members: [{ id: 'v', name: '验收员', role: 'verifier', body: { capabilities: { images: false, imagesChecked: true } } }],
  }
  const prompt = verifierPromptOf({
    room: blindRoom,
    stage: blindRoom.stages[0],
    stageIndex: 0,
    verifier: 'v',
    evidence: { id: 'e1' },
    meta: { diff: '', changedFiles: [] },
    messages: [],
    shots: [{
      path: '/tmp/attachments/page.png',
      name: 'page.png',
      label: 'out/page.svg',
      audit: { colors: 120, contrast: 5, blank: false, notes: ['尺寸 1200×900'] },
    }],
  })
  assert.doesNotMatch(prompt, /attached-image/)
  assert.match(prompt, /这台引擎看不到图像/)
  assert.match(prompt, /120/)
  assert.match(prompt, /不要声称看过/)
})

test('an unchecked verifier is told vision is unconfirmed, not that it cannot see', () => {
  const unknownRoom = {
    ...room,
    members: [{ id: 'v', name: '验收员', role: 'verifier', body: { capabilities: { images: false } } }],
  }
  const prompt = verifierPromptOf({
    room: unknownRoom,
    stage: unknownRoom.stages[0],
    stageIndex: 0,
    verifier: 'v',
    evidence: { id: 'e1' },
    meta: { diff: '', changedFiles: [] },
    messages: [],
    shots: [{
      path: '/tmp/attachments/page.png',
      name: 'page.png',
      label: 'out/page.svg',
      audit: { colors: 120, contrast: 5, blank: false, notes: ['尺寸 1200×900'] },
    }],
  })
  assert.doesNotMatch(prompt, /attached-image/)
  assert.match(prompt, /还没确认这台引擎能不能看图/)
  assert.doesNotMatch(prompt, /这台引擎看不到图像/)
  assert.match(prompt, /不要声称看过/)
})

test('a sighted verifier gets the images for objective checks; visual taste stays with the person', () => {
  const base = {
    room,
    stage: room.stages[0],
    stageIndex: 0,
    verifier: 'v',
    evidence: { id: 'e1' },
    meta: { diff: '', changedFiles: [] },
    messages: [],
  }
  const seen = verifierPromptOf({
    ...base,
    shots: [{
      path: '/tmp/attachments/page.png',
      name: 'page.png',
      label: 'out/page.svg',
      audit: { colors: 120, contrast: 5, blank: false, notes: ['尺寸 1200×900'] },
    }],
  })
  assert.match(seen, /attached-image/)
  assert.match(seen, /视觉好不好看由人判断/)
  assert.doesNotMatch(seen, /"seen"/)
  const blank = verifierPromptOf({
    ...base,
    shots: [{
      path: '/tmp/attachments/blank.png',
      name: 'blank.png',
      label: 'out/blank.svg',
      audit: { colors: 0, contrast: 1, blank: true, notes: ['接近空白'] },
    }],
  })
  assert.match(blank, /直接判不通过/)
})

test('the verifier sees how many requirements have checks and how many need judgment', () => {
  const contractRoom = {
    ...room,
    plan: {
      contract: {
        outcomes: [
          {
            id: 'c1',
            statement: '导出按钮能导出文件',
            observable: '点一下得到文件',
            acceptance: { kind: 'evidence', examples: [{ input: 'node check.mjs', expect: 'ok' }] },
          },
          {
            id: 'c2',
            statement: '按钮看起来协调',
            observable: '视觉上协调',
            covers: ['把导出按钮做出来'],
            acceptance: { kind: 'judgment', why: '视觉只能人判断' },
          },
        ],
      },
    },
    stages: [{
      title: '实现',
      kind: 'deliverable',
      state: 'active',
      deliverable: '导出按钮能用',
      clauseIds: ['c1', 'c2'],
    }],
  }
  const prompt = verifierPromptOf({
    room: contractRoom,
    stage: contractRoom.stages[0],
    stageIndex: 0,
    verifier: 'v',
    targets: ['v'],
    ids: ['v'],
    evidence: { id: 'e1' },
    messages: [],
  })
  assert.match(prompt, /2 条契约要求：1 条有可重跑检查，1 条只能由你判断/)
  // 目标原话跟着要求一起给验收员：判的是目标那句话，不是契约改写后的说法。
  assert.match(prompt, /目标原话：把导出按钮做出来/)
  assert.match(prompt, /目标覆盖：目标 1 句里 1 句有契约要求/)
})

test('a human visual judgment is not handed to the verifier', () => {
  const contractRoom = {
    ...room,
    goal: '把鸟图修好',
    plan: {
      contract: {
        outcomes: [
          {
            id: 'shot',
            statement: '截图不是空白',
            observable: '打开渲染图',
            acceptance: { kind: 'evidence', visual: true, examples: [{ input: '打开 out/page.html', expect: '不是空白' }] },
          },
          {
            id: 'look',
            statement: '鸟图好看',
            observable: '人看效果',
            acceptance: { kind: 'judgment', visual: true, why: '好不好看由人判断' },
          },
        ],
      },
    },
    stages: [{
      title: '实现',
      kind: 'deliverable',
      state: 'active',
      deliverable: '鸟图',
      clauseIds: ['shot', 'look'],
    }],
  }
  const prompt = verifierPromptOf({
    room: contractRoom,
    stage: contractRoom.stages[0],
    stageIndex: 0,
    verifier: 'v',
    targets: ['v'],
    ids: ['v'],
    evidence: { id: 'e1' },
    messages: [],
  })
  // 客观视觉留给验收员按例子核对；画面好不好看由人看，不进它的覆盖清单。
  assert.match(prompt, /1 条有可重跑检查，0 条只能由你判断，1 条视觉效果由人判断/)
  assert.doesNotMatch(prompt, /\[look\]/)
  assert.match(prompt, /视觉结果里要人判断的部分由人看过再定/)
})

test('a stage with only human visual requirements asks the verifier for no coverage', () => {
  const contractRoom = {
    ...room,
    goal: '把鸟图修好',
    plan: {
      contract: {
        outcomes: [{
          id: 'look',
          statement: '鸟图好看',
          observable: '人看效果',
          acceptance: { kind: 'judgment', visual: true, why: '好不好看由人判断' },
        }],
      },
    },
    stages: [{
      title: '实现',
      kind: 'deliverable',
      state: 'active',
      deliverable: '鸟图',
      clauseIds: ['look'],
    }],
  }
  const prompt = verifierPromptOf({
    room: contractRoom,
    stage: contractRoom.stages[0],
    stageIndex: 0,
    verifier: 'v',
    targets: ['v'],
    ids: ['v'],
    evidence: { id: 'e1' },
    messages: [],
  })
  // 整步都是人判视觉：不能骗验收员说“平台都已经跑过”，也不能逼它编一条假覆盖。
  assert.match(prompt, /没有需要你逐条覆盖的要求/)
  assert.match(prompt, /coverage 写空数组/)
  assert.doesNotMatch(prompt, /平台都已经跑过/)
})

test('the verifier sees a goal sentence the contract did not pick up', () => {
  const room = {
    id: 'room-1',
    roomType: 'studio',
    goal: '把导出按钮做出来。README 里补两行用法。',
    plan: {
      contract: {
        outcomes: [{
          id: 'c1',
          statement: '导出按钮能用',
          observable: '点导出会下载文件',
          covers: ['把导出按钮做出来'],
          acceptance: { kind: 'judgment', why: '点一下看结果' },
        }],
        nonGoals: ['不做移动端'],
      },
    },
    stages: [{ title: '实现', kind: 'deliverable', state: 'active', deliverable: '导出按钮能用', clauseIds: ['c1'] }],
    members: [{ id: 'v', name: '验收员', role: 'verifier', body: { capabilities: { images: true } } }],
  }
  const prompt = verifierPromptOf({
    room,
    stage: room.stages[0],
    stageIndex: 0,
    verifier: 'v',
    targets: ['v'],
    ids: ['v'],
    evidence: { id: 'e1' },
    messages: [],
  })
  assert.match(prompt, /README 里补两行用法/)
  assert.match(prompt, /属于后面步骤的留到后面/)
})
