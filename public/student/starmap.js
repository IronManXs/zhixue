/* ============================================================
   知识星空 — 主逻辑
   d3-force 力导向布局 + Canvas 渲染 + 答题交互
   ============================================================ */

// ===== 全局状态 =====
let state = {
  mapId: null,
  nodes: [],
  edges: [],
  chapters: [],
  chapterCenters: {},       // chapter名 → {x, y}
  selectedNode: null,
  simulation: null,
  currentQuestion: null,
  selectedOption: null,
  selectedDifficulty: null,
  camX: 0, camY: 0,
  camTargetX: 0, camTargetY: 0,
  camTargetZoom: 1,
  camAnimating: false,
  zoom: 1,
  isDragging: false,
  dragStartX: 0, dragStartY: 0,
  dragCamX: 0, dragCamY: 0,
};


// 转义 HTML 特殊字符
function esc(s) { return (s||'').replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/'/g,'&#39;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }


// ===== 难度选择 =====
function toggleDifficulty(diff) {
  const btns = document.querySelectorAll('.diff-btn');
  if (state.selectedDifficulty === diff) {
    // 取消选择
    state.selectedDifficulty = null;
    btns.forEach(b => b.classList.remove('active'));
  } else {
    state.selectedDifficulty = diff;
    btns.forEach(b => b.classList.toggle('active', b.dataset.diff === diff));
  }
}

// ===== 降级/AI出题弹窗 =====
function showNoQuestionDialog(difficulty) {
  const msg = '当前节点无' + difficulty + '难度题目，是否';
  var btns = '';
  if (difficulty === '中等') {
    btns = '<button class="btn btn-secondary" onclick="downgradeDifficulty();closeDialog()">降级</button> ';
    btns += '<button class="btn btn-accent" onclick="startAiAssist();closeDialog()">AI出题</button>';
  } else if (difficulty === '困难') {
    btns = '<button class="btn btn-secondary" onclick="downgradeDifficulty();closeDialog()">降级</button> ';
    btns += '<button class="btn btn-accent" onclick="startAiAssist();closeDialog()">AI出题</button>';
  } else {
    btns = '<button class="btn btn-accent" onclick="startAiAssist();closeDialog()">AI出题</button>';
  }
  showDialog(msg + '？', btns);
}

function showDialog(msg, btns) {
  var el = document.getElementById('customDialog');
  if (!el) {
    el = document.createElement('div');
    el.id = 'customDialog';
    el.className = 'modal-overlay';
    el.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:300;display:flex;align-items:center;justify-content:center';
    el.onclick = function(e) { if(e.target===el) closeDialog(); };
    document.body.appendChild(el);
  }
  el.style.display = 'flex';
  el.innerHTML = '<div class="glass" style="padding:24px 32px;border-radius:16px;text-align:center;max-width:360px">' +
    '<div style="font-size:15px;margin-bottom:16px;line-height:1.6">' + msg + '</div>' +
    '<div style="display:flex;gap:8px;justify-content:center">' + btns + '</div></div>';
}

function closeDialog() {
  var el = document.getElementById('customDialog');
  if (el) el.style.display = 'none';
}

function downgradeDifficulty() {
  var map = { '中等': '简单', '困难': '中等' };
  var lower = map[state.selectedDifficulty];
  if (lower) {
    state.selectedDifficulty = lower;
    // Update button highlights
    document.querySelectorAll('.diff-btn').forEach(function(b) {
      b.classList.toggle('active', b.dataset.diff === lower);
    });
    startAnswer();
  }
}
// ===== 初始化 =====
(async function init() {
  const user = requireAuth();
  if (!user) return;

  // 显示用户信息
  document.getElementById('userInfo').textContent = `${user.realName || ''} ${user.studentNumber || ''}`;
  const avatar = document.getElementById('userAvatar');
  avatar.textContent = (user.realName || '学')[0];

  try {
    // 检查任务状态
    let taskStatus = { hasActiveTask: true };
    try {
      taskStatus = await student.taskStatus();
    } catch (e) {
      // 忽略，默认允许访问
    }

    if (!taskStatus.hasActiveTask) {
      showTaskMask('当前无测验任务', '请等待教师布置新的测验任务');
      return;
    }
    if (taskStatus.expired) {
      showTaskMask('测验已结束', '本次测验已截止，你可继续浏览已学内容');
      _taskExpired = true;
      // 虽然过期但仍加载星空图，只是禁用答题
    }

    // 获取地图列表
    const maps = await student.maps();
    if (maps.length === 0) {
      showError('暂无可用知识地图，请联系教师');
      return;
    }
    state.mapId = maps[0].id;

    // 加载星空图数据
    await loadStarmap();
  } catch (err) {
    showError(err.message);
  }
})();

// ===== 加载星空图 =====
async function loadStarmap() {
  const loading = document.getElementById('loading');
  loading.style.display = 'flex';

  try {
    const data = await student.starmap(state.mapId);
    state.nodes = data.nodes;
    state.edges = data.edges;
    state.chapters = data.chapters;

    loading.style.display = 'none';

    renderStarmap();
    renderChapterNav();
  } catch (err) {
    loading.innerHTML = `<div style="color:var(--error)">加载失败: ${err.message}</div>`;
  }
}

// ===== 渲染星空图 =====
function renderStarmap() {
  const container = document.querySelector('.starmap-container');
  const canvas = document.getElementById('starmapCanvas');
  const rect = container.getBoundingClientRect();

  canvas.width = rect.width * devicePixelRatio;
  canvas.height = rect.height * devicePixelRatio;
  canvas.style.width = rect.width + 'px';
  canvas.style.height = rect.height + 'px';

  const ctx = canvas.getContext('2d');
  ctx.scale(devicePixelRatio, devicePixelRatio);

  const W = rect.width;
  const H = rect.height;

  // ——— 1. 计算章节中心（自动聚簇环形分布） ———
  const chapterNames = [...new Set(state.nodes.map(n => n.chapter))];
  state.chapterCenters = {};
  const ringRadius = Math.min(W, H) * 0.28;
  const count = chapterNames.length;
  const phaseOffset = count === 1 ? 0 : -Math.PI / 2;  // 单章节目录居中，多章从顶部开始
  chapterNames.forEach((ch, i) => {
    const angle = phaseOffset + (2 * Math.PI * i) / count;
    state.chapterCenters[ch] = {
      x: W / 2 + ringRadius * Math.cos(angle),
      y: H / 2 + ringRadius * Math.sin(angle),
    };
  });

  // ——— 2. 初始化节点位置（在章节中心附近） ———
  for (const n of state.nodes) {
    n.radius = 18 + Math.min(Math.sqrt(n.questionCount || 1) * 4, 20);
    const center = state.chapterCenters[n.chapter];
    n.x = center.x + (Math.random() - 0.5) * 80;
    n.y = center.y + (Math.random() - 0.5) * 80;
  }

  // ——— 3. 映射 edges ———
  for (const e of state.edges) {
    e.source = e.source_id;
    e.target = e.target_id;
  }

  // ——— 4. 多中心力导向模拟 ———
  state.simulation = d3.forceSimulation(state.nodes)
    .force('link', d3.forceLink(state.edges).id(d => d.id).distance(90).strength(0.25))
    .force('charge', d3.forceManyBody().strength(-80))
    .force('collision', d3.forceCollide().radius(d => d.radius + 6))
    .force('x', d3.forceX(d => state.chapterCenters[d.chapter].x).strength(0.05))
    .force('y', d3.forceY(d => state.chapterCenters[d.chapter].y).strength(0.05))
    .alphaDecay(0.02)
    .on('tick', () => draw(ctx, W, H));

  // 在 Canvas 上监听点击
  // 将屏幕坐标转换为图谱坐标（考虑相机偏移和缩放）
function screenToGraph(sx, sy) {
  return {
    x: (sx - state.camX) / state.zoom,
    y: (sy - state.camY) / state.zoom,
  };
}

// 拖拽平移
canvas.addEventListener('mousedown', (e) => {
  state.isDragging = true;
  state.dragStartX = e.offsetX;
  state.dragStartY = e.offsetY;
  state.dragCamX = state.camX;
  state.dragCamY = state.camY;
  canvas.style.cursor = 'grabbing';
});

canvas.addEventListener('mousemove', (e) => {
  if (state.isDragging) {
    state.camX = state.dragCamX + (e.offsetX - state.dragStartX);
    state.camY = state.dragCamY + (e.offsetY - state.dragStartY);
    state.camAnimating = false;
    const rect = canvas.parentElement.getBoundingClientRect();
    draw(ctx, rect.width, rect.height);
    return;
  }
  const p = screenToGraph(e.offsetX, e.offsetY);
  let hit = null;
  for (const n of state.nodes) {
    const dx = p.x - n.x;
    const dy = p.y - n.y;
    if (Math.sqrt(dx * dx + dy * dy) < n.radius + 5) { hit = n; break; }
  }
  canvas.style.cursor = hit ? 'pointer' : 'default';
  showTooltip(hit, e.offsetX, e.offsetY);
});

canvas.addEventListener('mouseup', () => { state.isDragging = false; });
canvas.addEventListener('mouseleave', () => {
  state.isDragging = false;
  document.getElementById('tooltip').style.display = 'none';
});

// 点击选中节点（区分拖拽和点击事件）
canvas.addEventListener('click', (e) => {
  if (state.isDragging) return;
  const p = screenToGraph(e.offsetX, e.offsetY);
  let minDist = Infinity, hitNode = null;
  for (const n of state.nodes) {
    const dx = p.x - n.x;
    const dy = p.y - n.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < n.radius + 5 && dist < minDist) { minDist = dist; hitNode = n; }
  }
  if (hitNode) selectNode(hitNode);
}, { passive: true });

// 滚轮缩放（以鼠标位置为中心）
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const delta = e.deltaY > 0 ? 0.9 : 1.1;
  const newZoom = Math.max(0.3, Math.min(3, state.zoom * delta));
  const mx = e.offsetX;
  const my = e.offsetY;
  state.camX = mx - (mx - state.camX) * (newZoom / state.zoom);
  state.camY = my - (my - state.camY) * (newZoom / state.zoom);
  state.zoom = newZoom;
  state.camAnimating = false;
  const rect = canvas.parentElement.getBoundingClientRect();
  draw(ctx, rect.width, rect.height);
}, { passive: false });
}

// ===== Canvas 绘制 =====
function draw(ctx, W, H) {
  // 相机平滑跟随（位置 + 缩放）
  if (state.camAnimating) {
    state.camX += (state.camTargetX - state.camX) * 0.08;
    state.camY += (state.camTargetY - state.camY) * 0.08;
    state.zoom += (state.camTargetZoom - state.zoom) * 0.08;
    if (Math.abs(state.camX - state.camTargetX) < 0.5 && Math.abs(state.camY - state.camTargetY) < 0.5
        && Math.abs(state.zoom - state.camTargetZoom) < 0.005) {
      state.camX = state.camTargetX;
      state.camY = state.camTargetY;
      state.zoom = state.camTargetZoom;
      state.camAnimating = false;
    }
    requestAnimationFrame(() => {
      const c = document.getElementById('starmapCanvas');
      const r = c.parentElement.getBoundingClientRect();
      draw(c.getContext('2d'), r.width, r.height);
    });
  }
  ctx.save();
  ctx.translate(state.camX, state.camY);
  ctx.scale(state.zoom, state.zoom);
  ctx.clearRect(-5000, -5000, 10000, 10000);

  // 绘制边
  for (const e of state.edges) {
    const sx = e.source.x || e.source;
    const sy = e.source.y || e.source;
    const tx = e.target.x || e.target;
    const ty = e.target.y || e.target;

    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(tx, ty);
    const _eA = (e.source.dimmed || e.target.dimmed) ? 0.02 : 0.08;
    ctx.strokeStyle = `rgba(255,255,255,${_eA})`;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // 绘制节点（发光球体）
  for (const n of state.nodes) {
    const r = n.radius;

    // 外发光
    if (n.dimmed) ctx.globalAlpha = 0.2;
    const gradient = ctx.createRadialGradient(n.x, n.y, 0, n.x, n.y, r * 2.5);
    gradient.addColorStop(0, n.color + '40');
    gradient.addColorStop(1, 'transparent');
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(n.x, n.y, r * 2.5, 0, Math.PI * 2);
    ctx.fill();
    if (n.dimmed) ctx.globalAlpha = 1;

    // 主体
    const mainGradient = ctx.createRadialGradient(n.x - r * 0.3, n.y - r * 0.3, 0, n.x, n.y, r);
    mainGradient.addColorStop(0, '#ffffff');
    mainGradient.addColorStop(0.3, n.color);
    mainGradient.addColorStop(1, n.color + '80');
    ctx.fillStyle = mainGradient;
    ctx.beginPath();
    ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
    ctx.fill();

    // 选中发光环
    if (state.selectedNode && state.selectedNode.id === n.id) {
      ctx.strokeStyle = 'rgba(255,255,255,0.6)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(n.x, n.y, r + 4, 0, Math.PI * 2);
      ctx.stroke();

      // 动画光环
      const pulse = Date.now() / 1000;
      const outerR = r + 8 + Math.sin(pulse * 2) * 4;
      ctx.strokeStyle = `rgba(255,255,255,${0.15 + Math.sin(pulse * 2) * 0.1})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(n.x, n.y, outerR, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 掌握度标识
    if (n.masterStatus === 'mastered') {
      ctx.fillStyle = '#50C878';
      ctx.font = '12px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText('✓', n.x, n.y - r - 4);
    }

    // 文字标签
    ctx.fillStyle = n.dimmed ? '#4A5278' : '#F0F4FF';
    ctx.font = '12px "Noto Sans SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(n.label, n.x, n.y + r + 6);
  }

    ctx.restore();

  // 继续 tick 动画
  requestAnimationFrame(() => {
    if (state.simulation && state.simulation.alpha() > 0.001) {
      // simulation 的 tick 事件会触发 draw
    }
  });
}

// ===== 选中节点 =====
function selectNode(node) {
  state.selectedNode = node;
  _nodeExhausted = false;

  const bar = document.getElementById('bottomBar');
  bar.style.display = 'flex';

  document.getElementById('nodeChapter').textContent = node.chapter;
  document.getElementById('nodeName').textContent = node.knowledgePoint;
  // 显示难度分布
  const dd = node.difficultyDist || {};
  const parts = [];
  if (dd.容易) parts.push('容易' + dd.容易);
  if (dd.中等) parts.push('中等' + dd.中等);
  if (dd.困难) parts.push('困难' + dd.困难);
  const diffText = parts.length > 0 ? parts.join(' ') : '暂无题目';
  document.getElementById('nodeDifficulty').textContent = '难度：' + diffText;

  const masteryEl = document.getElementById('nodeMastery');
  const displayRate = (node.totalAnswered > 0 && node.bktPknow > 0) ? Math.round(node.bktPknow * 100) : Math.round((node.weightedRate || 0) * 100);
  const hasData = node.totalAnswered > 0 || node.weightedRate > 0;
  if (node.masterStatus === 'mastered') {
    masteryEl.className = 'badge badge-success';
    masteryEl.textContent = '掌握度：' + displayRate + '% ✓';
  } else if (node.masterStatus === 'learning') {
    masteryEl.className = 'badge badge-warning';
    masteryEl.textContent = hasData ? '掌握度：' + (displayRate > 0 ? displayRate + '%' : '0%') : '数据收集中';
  } else {
    masteryEl.className = 'badge badge-info';
    masteryEl.textContent = '未开始';
  }

  document.getElementById('nodeQuestionCount').textContent = `题目：${node.questionCount || 0} 道`;

  // AI 帮加练按钮 — 已掌握或题库耗尽时显示
  updateAiButton();

  // 答题回顾按钮 — 有答题记录时显示
  const reviewBtn = document.getElementById('btnReview');
  reviewBtn.style.display = (node.totalAnswered > 0) ? 'inline-flex' : 'none';

  // 选中后立即重绘
  const c = document.getElementById("starmapCanvas");
  const r = c.parentElement.getBoundingClientRect();
  draw(c.getContext("2d"), r.width, r.height);
}

// ===== Tooltip =====
function showTooltip(node, x, y) {
  const el = document.getElementById('tooltip');
  if (!node) {
    el.style.display = 'none';
    return;
  }

  el.style.display = 'block';
  el.innerHTML = `
    <div class="tt-chapter">${node.chapter}</div>
    <div class="tt-name">${node.knowledgePoint}</div>
    <div class="tt-stats">${node.questionCount || 0} 道题 · 
      ${node.masterStatus === 'mastered' ? '已掌握 ✓' : 
        node.masterStatus === 'learning' ? '学习中' : '未开始'}</div>
  `;

  // 定位
  const container = document.querySelector('.starmap-container');
  const rect = container.getBoundingClientRect();
  let left = x + 16;
  let top = y - 10;
  if (left + 160 > rect.width) left = x - 160;
  if (top < 0) top = y + 20;
  el.style.left = left + 'px';
  el.style.top = top + 'px';
}

// ===== 章节导航 =====
function renderChapterNav() {
  const nav = document.getElementById('chapterNav');
  nav.innerHTML = '';
  // 按真实章节号排序（一<二<三<四<五）
  const sorted = [...state.chapters].sort((a, b) => {
    const nums = ['一','二','三','四','五','六','七','八','九','十'];
    const ai = nums.findIndex(n => a.name.includes(n));
    const bi = nums.findIndex(n => b.name.includes(n));
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
  });

  // "全部"标签 — 回到总览
  const allTab = document.createElement('div');
  allTab.className = 'chapter-tab active';
  allTab.textContent = '全部';
  allTab.style.color = '#888';
  allTab.onclick = () => {
    document.querySelectorAll('.chapter-tab').forEach(t => t.classList.remove('active'));
    allTab.classList.add('active');
    // 取消暗淡
    for (const n of state.nodes) { n.dimmed = false; }
    // 回到总览：中心居中 + zoom=1
    const container = document.querySelector('.starmap-container');
    const W = container.getBoundingClientRect().width;
    const H = container.getBoundingClientRect().height;
    state.camTargetX = W / 2;
    state.camTargetY = H / 2;
    state.camTargetZoom = 1;
    state.camAnimating = true;
    const canvas = document.getElementById('starmapCanvas');
    const rect = canvas.parentElement.getBoundingClientRect();
    draw(canvas.getContext('2d'), rect.width, rect.height);
  };
  nav.appendChild(allTab);

  sorted.forEach((ch) => {
    const tab = document.createElement('div');
    tab.className = 'chapter-tab';
    tab.textContent = ch.name;
    tab.style.color = ch.color;
    tab.onclick = () => {
      document.querySelectorAll('.chapter-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');

      // 高亮/暗淡节点
      for (const n of state.nodes) { n.dimmed = n.chapter !== ch.name; }

      // 使用已知的章节中心精确定位
      const center = state.chapterCenters[ch.name];
      if (center) {
        const container = document.querySelector('.starmap-container');
        const W = container.getBoundingClientRect().width;
        const H = container.getBoundingClientRect().height;
        state.camTargetX = W / 2 - center.x * 1.4;
        state.camTargetY = H / 2 - center.y * 1.4;
        state.camTargetZoom = 1.4;
        state.camAnimating = true;
      }

      // 手动重绘
      const canvas = document.getElementById('starmapCanvas');
      const rect = canvas.parentElement.getBoundingClientRect();
      draw(canvas.getContext('2d'), rect.width, rect.height);
    };
    nav.appendChild(tab);
  });
}

// ===== 答题流程 =====
let currentQuestionData = null;
let selectedOption = null;

async function startAnswer() {
  if (!state.selectedNode) return;

  if (_taskExpired) {
    alert('测验已结束，无法继续答题');
    return;
  }

  const loading = document.getElementById('answerLoading');
  const btn = document.getElementById('btnConfirm');

  loading.style.display = 'flex';
  btn.style.display = 'none';

  try {
    const diffParam = state.selectedDifficulty || '';
    const url = '/api/student/nodes/' + state.selectedNode.id + '/question?difficulty=' + encodeURIComponent(diffParam);
    const result = await (await fetch(url, { headers: { Authorization: 'Bearer ' + getToken() } })).json();
    loading.style.display = 'none';

    // 题库全部答对耗尽
    if (result.allExhausted) {
      _nodeExhausted = true;
      updateAiButton();
      showDialog('当前节点题库已耗尽，是否使用AI加练？',
        '<button class="btn btn-accent" onclick="startAiAssist();closeDialog()">AI 加练</button>');
      return;
    }
    _nodeExhausted = false;

    if (!result.hasQuestion || !result.question) {
      if (result.queueEmpty && state.selectedDifficulty) {
        showNoQuestionDialog(state.selectedDifficulty);
      } else {
        alert('该知识点暂无题目');
      }
      return;
    }

    currentQuestionData = result.question;
    selectedOption = null;
    showQuestion(result.question);
  } catch (err) {
    loading.style.display = 'none';
    alert('获取题目失败: ' + err.message);
  }
}

function showQuestion(q) {
  document.getElementById('answerType').textContent =
    ({ single_choice: '单选题', multi_choice: '多选题', judge: '判断题' })[q.type] || q.type;
  document.getElementById('answerDifficulty').textContent = q.difficulty;

  // 题干
  const stemEl = document.getElementById('answerStem');
  stemEl.textContent = q.stem;

  // 选项
  const optEl = document.getElementById('answerOptions');
  optEl.innerHTML = '';
  if (q.options && q.options.length > 0) {
    for (const opt of q.options) {
      const item = document.createElement('div');
      item.className = 'option-item';
      item.innerHTML = `
        <div class="option-label">${opt.label}</div>
        <div>${opt.text}</div>
      `;
      item.onclick = () => selectOption(q, opt, item);
      optEl.appendChild(item);
    }
  }

  document.getElementById('btnConfirm').style.display = 'block';
  document.getElementById('btnConfirm').disabled = false;
  document.getElementById('btnConfirm').textContent = '确认答案';

  // 显示浮层
  document.getElementById('answerModal').style.display = 'flex';
}

function selectOption(q, opt, el) {
  if (q.type === 'multi_choice') {
    // 多选题：切换选中状态
    el.classList.toggle('selected');
    if (!Array.isArray(selectedOption)) selectedOption = [];
    const label = opt.label;
    if (selectedOption.includes(label)) {
      selectedOption = selectedOption.filter(l => l !== label);
    } else {
      selectedOption.push(label);
    }
    return;
  }
  // 单选题和判断题：单选
  document.querySelectorAll('.option-item').forEach(o => o.classList.remove('selected'));
  el.classList.add('selected');
  selectedOption = q.type === 'judge' ? opt.text : opt.label;
}

async function submitAnswer() {
  const isMulti = currentQuestionData?.type === 'multi_choice';
  if (isMulti ? (!Array.isArray(selectedOption) || selectedOption.length === 0) : !selectedOption) {
    alert('请选择一个选项');
    return;
  }

  const q = currentQuestionData;
  if (!q) return;

  const btn = document.getElementById('btnConfirm');
  btn.disabled = true;
  btn.textContent = '提交中...';

  // 多选题：数组转字母串（如 ['A','C'] → 'AC'）
  const studentAnswer = isMulti ? [...selectedOption].sort().join('') : selectedOption;

  try {
    const result = await student.answer({
      nodeId: state.selectedNode.id,
      questionId: q.id,
      questionType: q.type,
      difficulty: q.difficulty,
      sourceTag: q.sourceTag,
      studentAnswer,
      answerTimeMs: 0,
    });

    // 显示对错标记
    document.querySelectorAll('.option-item').forEach(el => {
      const label = el.querySelector('.option-label').textContent;
      if (isMulti) {
        // 多选题：correctAnswer 是字母串（如 "ABC"），检查选项是否在答案中
        const isCorrectOpt = result.correctAnswer.includes(label);
        const isSelected = Array.isArray(selectedOption) && selectedOption.includes(label);
        if (isCorrectOpt) el.classList.add('correct');
        else if (isSelected) el.classList.add('wrong');
      } else {
        if (label === result.correctAnswer) el.classList.add('correct');
        if (label === selectedOption && !result.isCorrect) el.classList.add('wrong');
      }
    });

    // 关闭答题浮层，打开反馈卡
    setTimeout(() => {
      closeAnswer();
      showFeedback(result);
    }, 800);
  } catch (err) {
    btn.disabled = false;
    btn.textContent = '确认答案';
    alert('提交失败: ' + err.message);
  }
}

function closeAnswer() {
  document.getElementById('answerModal').style.display = 'none';
  document.getElementById('answerOptions').innerHTML = '';
  currentQuestionData = null;
  selectedOption = null;
}

// ===== 反馈卡 =====
function showFeedback(result) {
  const icon = document.getElementById('feedbackIcon');
  const title = document.getElementById('feedbackTitle');
  const detail = document.getElementById('feedbackDetail');

  if (result.isCorrect) {
    icon.className = 'feedback-icon correct';
    icon.textContent = '✓';
    title.textContent = '回答正确！';
    title.style.color = 'var(--success)';
  } else {
    icon.className = 'feedback-icon wrong';
    icon.textContent = '✗';
    title.textContent = `回答错误，正确答案是 ${result.correctAnswer}`;
    title.style.color = 'var(--error)';
  }

  // 显示实时数据
  const answered = result.mastery.totalAnswered || 0;
  const correct = result.mastery.totalCorrect || 0;
  const rate = result.mastery.weightedRate || 0;
  const ratePct = Math.round(rate * 100);
  const diff = result.mastery.currentDifficulty;
  // 不足 6 题时不显示加权得分（算法需要最低 6 题才有意义）
  var detailText = `已答 ${answered} 题 · 正确 ${correct} 题 · `;
  if (answered < 6) {
    detailText += `数据收集中（需答满 6 题）· 难度 ${diff}`;
  } else {
    detailText += `加权得分 ${ratePct}% · 难度 ${diff}`;
  }
  detail.textContent = detailText;

  const masteryEl = document.getElementById('feedbackMastery');
  if (result.mastery.mastered) {
    masteryEl.innerHTML = '<span class="badge badge-success">🎉 已掌握！可尝试 AI 帮加练</span>';
    document.getElementById('feedbackAiBtn').style.display = 'inline-flex';
  } else {
    const needed = Math.max(0, 6 - answered);
  if (needed > 0) {
    masteryEl.textContent = `还需答 ${needed} 题达到评估线（已答 ${answered} 题）`;
  } else {
    masteryEl.textContent = `已答 ${answered} 题，继续答题提高掌握度`;
  }
    document.getElementById('feedbackAiBtn').style.display = 'none';
  }

    // Show question analysis/explanation/extension
  const qd = result.questionDetails;
  if (qd && (qd.analysis || qd.explanation || qd.extension)) {
    var h = '<div style="margin-top:16px;padding-top:16px;border-top:1px solid rgba(255,255,255,0.08);text-align:left;font-size:13px;line-height:1.7">';
    if (qd.analysis) h += '<div style="margin-bottom:8px"><span style="color:var(--accent-cyan);font-weight:500">\uD83D\uDCCC 考点分析</span><br>' + esc(qd.analysis) + '</div>';
    if (qd.explanation) h += '<div style="margin-bottom:8px"><span style="color:var(--success);font-weight:500">\uD83D\uDCA1 答案解析</span><br>' + esc(qd.explanation) + '</div>';
    if (qd.extension) h += '<div><span style="color:var(--accent-purple);font-weight:500">\uD83D\uDD17 延伸拓展</span><br>' + esc(qd.extension) + '</div>';
    h += '</div>';
        var dc = document.getElementById('feedbackDetails');
    if (!dc) { dc = document.createElement('div'); dc.id = 'feedbackDetails'; document.getElementById('feedbackMastery').insertAdjacentElement('afterend', dc); }
    dc.innerHTML = h;
  } else {
    var d2 = document.getElementById('feedbackDetails');
    if (d2) d2.innerHTML = '';
  }

  document.getElementById('feedbackModal').style.display = 'flex';

  // 刷新底部栏的掌握状态
  // 本地更新节点状态，避免重载整个星空图
  if (state.selectedNode) {
    state.selectedNode.masterStatus = result.mastery.mastered ? 'mastered' : 'learning';
    state.selectedNode.weightedRate = result.mastery.weightedRate || 0;
    state.selectedNode.totalAnswered = result.mastery.totalAnswered || 0;
    state.selectedNode.totalCorrect = result.mastery.totalCorrect || 0;
    if (result.mastery.pKnow) state.selectedNode.bktPknow = result.mastery.pKnow;
    // 刷新底部栏显示
    selectNode(state.selectedNode);
  }
}

function closeFeedback() {
  document.getElementById('feedbackModal').style.display = 'none';
}

// ===== AI 帮加练 =====
async function startAiAssist() {
  if (!state.selectedNode) return;

  if (_taskExpired) {
    alert('测验已结束，无法继续答题');
    return;
  }

  const aiBtn = document.getElementById('btnAiAssist');
  aiBtn.disabled = true;
  aiBtn.textContent = '生成中...';

  try {
    const result = await student.aiAssist(state.selectedNode.id);

    if (!result.success || !result.question) {
      alert('AI 出题失败: ' + (result.error || '未知错误'));
      return;
    }

    currentQuestionData = result.question;
    selectedOption = null;
    showQuestion(result.question);
  } catch (err) {
    alert('AI 帮加练失败: ' + err.message);
  } finally {
    aiBtn.disabled = false;
    aiBtn.textContent = 'AI 帮加练';
  }
}

// ===== 错误提示 =====
function showError(msg) {
  const loading = document.getElementById('loading');
  loading.style.display = 'flex';
  loading.innerHTML = `<div style="color:var(--error)">${msg}</div>`;
}

// ===== 任务遮罩 =====
let _taskExpired = false;
let _nodeExhausted = false;

function updateAiButton() {
  const aiBtn = document.getElementById('btnAiAssist');
  if (state.selectedNode) {
    aiBtn.style.display = (state.selectedNode.masterStatus === 'mastered' || _nodeExhausted) ? 'inline-flex' : 'none';
  }
}

// ===== 答题回顾 =====
let _reviewQuestions = [];
let _reviewIndex = 0;

async function showReview() {
  if (!state.selectedNode) return;
  const nodeId = state.selectedNode.id;
  document.getElementById('reviewModal').style.display = 'flex';
  document.getElementById('reviewBody').innerHTML = '<div style="font-size:13px;color:var(--text-dim)">加载中...</div>';
  try {
    const data = await student.reviewQuestions(nodeId);
    _reviewQuestions = data.questions || [];
    _reviewIndex = 0;
    renderReviewQuestion();
  } catch (err) {
    document.getElementById('reviewBody').innerHTML = '<div style="color:var(--error);font-size:13px">加载失败: ' + err.message + '</div>';
  }
}

function closeReview() {
  document.getElementById('reviewModal').style.display = 'none';
}

function reviewNav(dir) {
  _reviewIndex += dir;
  if (_reviewIndex < 0) _reviewIndex = 0;
  if (_reviewIndex >= _reviewQuestions.length) _reviewIndex = _reviewQuestions.length - 1;
  renderReviewQuestion();
}

function renderReviewQuestion() {
  const list = _reviewQuestions;
  const idx = _reviewIndex;
  document.getElementById('reviewPrev').style.display = idx <= 0 ? 'none' : '';
  document.getElementById('reviewNext').style.display = idx >= list.length - 1 ? 'none' : '';
  document.getElementById('reviewPage').textContent = list.length > 0 ? `${idx + 1} / ${list.length}` : '';

  if (list.length === 0) {
    document.getElementById('reviewBody').innerHTML = '<div style="font-size:13px;color:var(--text-dim)">暂无回顾内容</div>';
    return;
  }
  const q = list[idx];
  const optText = q.options && q.options.length > 0
    ? q.options.map(o => `${o.label}. ${o.text}`).join(' ｜ ')
    : '';
  const typeLabel = ({single_choice:'单选题',multi_choice:'多选题',judge:'判断题'})[q.type] || q.type;
  document.getElementById('reviewBody').innerHTML = `
    <div style="font-size:12px;color:var(--text-dim);margin-bottom:8px">${typeLabel} · ${q.difficulty}</div>
    <div style="font-size:14px;margin-bottom:10px;line-height:1.6">${esc(q.stem)}</div>
    ${optText ? `<div style="font-size:13px;color:var(--text-secondary);margin-bottom:10px">${esc(optText)}</div>` : ''}
    <div style="font-size:13px;color:var(--success);margin-bottom:6px">✅ 正确答案：${esc(q.answer)}</div>
    ${q.explanation ? `<div style="font-size:13px;margin-top:8px;padding:10px 12px;background:var(--bg-secondary);border-radius:var(--radius-sm);line-height:1.6"><span style="color:var(--accent-cyan);font-weight:500">💡 答案解析</span><br>${esc(q.explanation)}</div>` : ''}
    ${q.extension ? `<div style="font-size:13px;margin-top:8px;padding:10px 12px;background:var(--bg-secondary);border-radius:var(--radius-sm);line-height:1.6"><span style="color:var(--accent-purple);font-weight:500">🔗 延伸拓展</span><br>${esc(q.extension)}</div>` : ''}
  `;
}

function showTaskMask(title, message) {
  const loading = document.getElementById('loading');
  loading.style.display = 'flex';
  loading.innerHTML = `
    <div style="text-align:center;padding:20px">
      <div style="font-size:40px;margin-bottom:12px">📋</div>
      <div style="font-size:18px;font-weight:600;color:var(--text-primary);margin-bottom:8px">${esc(title)}</div>
      <div style="font-size:14px;color:var(--text-secondary);line-height:1.6">${esc(message)}</div>
    </div>`;
}

// ===== 窗口缩放处理 =====
window.addEventListener('resize', () => {
  if (state.simulation) {
    state.simulation.stop();
  }
  renderStarmap();
});
