/* ============================================================
   力导向知识图谱 — 共享渲染器
   学生端 / 教师端共用同一套 Canvas + d3-force 渲染
   ============================================================ */

/**
 * 创建力导向知识图谱
 *
 * @param {HTMLCanvasElement} canvas   Canvas 元素
 * @param {Object} opts
 * @param {Array}  opts.nodes         节点数组 [{id, label, chapter, color, radius, questionCount, masterStatus, weightedRate}]
 * @param {Array}  opts.edges         边数组 [{source_id, target_id}]
 * @param {Function} opts.onNodeClick  节点点击回调 (node) => void
 * @param {Function} opts.onNodeHover  节点悬停回调 (node, x, y) => void
 * @returns {Function} 销毁函数，用于清理 simulation
 */
export function createForceGraph(canvas, opts) {
  const { nodes, edges, onNodeClick, onNodeHover } = opts;

  const rect = canvas.parentElement.getBoundingClientRect();
  canvas.width = rect.width * devicePixelRatio;
  canvas.height = rect.height * devicePixelRatio;
  canvas.style.width = rect.width + 'px';
  canvas.style.height = rect.height + 'px';

  const ctx = canvas.getContext('2d');
  ctx.scale(devicePixelRatio, devicePixelRatio);

  const W = rect.width;
  const H = rect.height;

  // 为节点添加位置和半径
  for (const n of nodes) {
    n.radius = 18 + Math.min(Math.sqrt(n.questionCount || 1) * 4, 20);
    n.x = W / 2 + (Math.random() - 0.5) * W * 0.6;
    n.y = H / 2 + (Math.random() - 0.5) * H * 0.6;
  }

  // 格式化边（d3-force 需要 source/target 引用）
  const edgeLinks = edges.map(e => ({
    source: typeof e.source === 'object' ? e.source.id : e.source_id,
    target: typeof e.target === 'object' ? e.target.id : e.target_id,
  }));

  // d3 力导向模拟
  const simulation = d3.forceSimulation(nodes)
    .force('link', d3.forceLink(edgeLinks)
      .id(d => d.id)
      .distance(130)
      .strength(0.3))
    .force('charge', d3.forceManyBody().strength(-280))
    .force('center', d3.forceCenter(W / 2, H / 2))
    .force('collision', d3.forceCollide().radius(d => d.radius + 10))
    .alphaDecay(0.03)
    .on('tick', () => drawFrame(ctx, W, H, nodes, edgeLinks));

  // 节点点击
  canvas.onclick = (e) => {
    const node = hitTest(nodes, e.offsetX, e.offsetY);
    if (node && onNodeClick) onNodeClick(node);
  };

  // 节点悬停
  canvas.onmousemove = (e) => {
    const node = hitTest(nodes, e.offsetX, e.offsetY);
    canvas.style.cursor = node ? 'pointer' : 'default';
    if (onNodeHover) onNodeHover(node, e.offsetX, e.offsetY);
  };

  canvas.onmouseleave = () => {
    if (onNodeHover) onNodeHover(null, 0, 0);
  };

  // 窗口缩放自适应
  const onResize = () => {
    const r = canvas.parentElement.getBoundingClientRect();
    canvas.width = r.width * devicePixelRatio;
    canvas.height = r.height * devicePixelRatio;
    canvas.style.width = r.width + 'px';
    canvas.style.height = r.height + 'px';
    ctx.scale(devicePixelRatio, devicePixelRatio);
    simulation.force('center', d3.forceCenter(r.width / 2, r.height / 2));
    simulation.alpha(0.3).restart();
  };
  window.addEventListener('resize', onResize);

  // 暴露方法
  canvas.__simulation = simulation;

  // 返回销毁函数
  return () => {
    simulation.stop();
    window.removeEventListener('resize', onResize);
    canvas.onclick = null;
    canvas.onmousemove = null;
    canvas.onmouseleave = null;
  };
}

// ==================== 内部函数 ====================

/**
 * 绘制一帧
 */
function drawFrame(ctx, W, H, nodes, edges) {
  ctx.clearRect(0, 0, W, H);

  // 绘制边
  for (const e of edges) {
    const sx = typeof e.source === 'object' ? e.source.x : e.source;
    const sy = typeof e.source === 'object' ? e.source.y : e.source;
    const tx = typeof e.target === 'object' ? e.target.x : e.target;
    const ty = typeof e.target === 'object' ? e.target.y : e.target;
    const dx = tx - sx;
    const dy = ty - sy;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < 2) continue;

    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(tx, ty);
    ctx.strokeStyle = 'rgba(255,255,255,0.10)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // 绘制节点（发光球体）
  for (const n of nodes) {
    const r = n.radius || 20;

    // 外发光
    const glow = ctx.createRadialGradient(n.x, n.y, 0, n.x, n.y, r * 2.5);
    glow.addColorStop(0, (n.color || '#4A90D9') + '40');
    glow.addColorStop(1, 'transparent');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(n.x, n.y, r * 2.5, 0, Math.PI * 2);
    ctx.fill();

    // 主体
    const main = ctx.createRadialGradient(n.x - r * 0.3, n.y - r * 0.3, 0, n.x, n.y, r);
    main.addColorStop(0, '#ffffff');
    main.addColorStop(0.3, n.color || '#4A90D9');
    main.addColorStop(1, (n.color || '#4A90D9') + '80');
    ctx.fillStyle = main;
    ctx.beginPath();
    ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
    ctx.fill();

    // 选中光环
    if (n.active) {
      const pulse = Date.now() / 1000;
      ctx.strokeStyle = 'rgba(255,255,255,0.5)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(n.x, n.y, r + 4, 0, Math.PI * 2);
      ctx.stroke();

      const outerR = r + 8 + Math.sin(pulse * 2) * 4;
      ctx.strokeStyle = `rgba(255,255,255,${0.15 + Math.sin(pulse * 2) * 0.1})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(n.x, n.y, outerR, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 掌握标识
    if (n.masterStatus === 'mastered') {
      ctx.fillStyle = '#50C878';
      ctx.font = '12px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText('✓', n.x, n.y - r - 4);
    }

    // 标签
    ctx.fillStyle = '#F0F4FF';
    ctx.font = '12px "Noto Sans SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(n.label || '', n.x, n.y + r + 6);
  }

  // 通知 simulation 继续 tick（仅在模拟阶段需要）
  if (nodes.length > 0) {
    const sim = nodes[0].__sim;
    if (sim && sim.alpha() > 0.001) {
      requestAnimationFrame(() => {});
    }
  }
}

/**
 * 碰撞检测 — 判断坐标是否落在某个节点上
 */
function hitTest(nodes, x, y) {
  let closest = null;
  let minDist = 30;
  for (const n of nodes) {
    const dx = x - n.x;
    const dy = y - n.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < (n.radius || 20) + 5 && dist < minDist) {
      minDist = dist;
      closest = n;
    }
  }
  return closest;
}
