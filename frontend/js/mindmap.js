export function renderMindmapSvg(treeData) {
  const root = treeData && typeof treeData === "object"
    ? treeData
    : { label: "논문 핵심 구조", children: [] };

  const branches = Array.isArray(root.children) ? root.children : [];

  // Calculate layout positions cleanly
  const colX = [50, 310, 600];
  const leafGapY = 46;
  const branchGapY = 22;

  let currentY = 45;
  const nodes = [];
  const edges = [];

  const branchCenters = [];

  branches.forEach((branch, bIdx) => {
    const palette = ["#5c7228", "#2563eb", "#0891b2", "#7c3aed", "#d97706", "#db2777"];
    const color = palette[bIdx % palette.length];
    const children = Array.isArray(branch.children) && branch.children.length
      ? branch.children
      : [];

    if (children.length === 0) {
      const by = currentY;
      const bId = `b_${bIdx}`;
      nodes.push({ id: bId, x: colX[1], y: by, label: branch.label || "항목", level: 1, color });
      branchCenters.push({ id: bId, y: by, color });
      currentY += leafGapY + branchGapY;
    } else {
      const leafYs = [];
      const bId = `b_${bIdx}`;
      children.forEach((leaf, lIdx) => {
        const ly = currentY;
        const lId = `l_${bIdx}_${lIdx}`;
        const label = typeof leaf === "string" ? leaf : (leaf.label || "");
        nodes.push({ id: lId, x: colX[2], y: ly, label, level: 2, color });
        leafYs.push({ id: lId, y: ly });
        currentY += leafGapY;
      });
      const by = (leafYs[0].y + leafYs[leafYs.length - 1].y) / 2;
      nodes.push({ id: bId, x: colX[1], y: by, label: branch.label || "분류", level: 1, color });
      leafYs.forEach((lf) => {
        edges.push({ x1: colX[1] + 210, y1: by, x2: colX[2], y2: lf.y, color });
      });
      branchCenters.push({ id: bId, y: by, color });
      currentY += branchGapY;
    }
  });

  const totalHeight = Math.max(360, currentY + 30);
  const rootY = branchCenters.length
    ? (branchCenters[0].y + branchCenters[branchCenters.length - 1].y) / 2
    : totalHeight / 2;

  nodes.push({
    id: "root",
    x: colX[0],
    y: rootY,
    label: root.label || "논문 핵심",
    level: 0,
    color: "#18181b",
  });

  branchCenters.forEach((bc) => {
    edges.push({ x1: colX[0] + 200, y1: rootY, x2: colX[1], y2: bc.y, color: bc.color });
  });

  const totalWidth = 910;
  const esc = (s) =>
    String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\[\[|\]\]/g, "");

  const edgePaths = edges
    .map((e) => {
      const mx = (e.x1 + e.x2) / 2;
      return `<path d="M ${e.x1} ${e.y1} C ${mx} ${e.y1}, ${mx} ${e.y2}, ${e.x2} ${e.y2}" fill="none" stroke="${e.color}" stroke-width="2" stroke-opacity="0.45" />`;
    })
    .join("\n");

  const nodeEls = nodes
    .map((n) => {
      const w = n.level === 0 ? 200 : n.level === 1 ? 210 : 270;
      const h = n.level === 0 ? 44 : 34;
      const fill = n.level === 0 ? "#18181b" : n.level === 1 ? "#ffffff" : "#f8fafc";
      const textFill = n.level === 0 ? "#ffffff" : "#18181b";
      const stroke = n.level === 0 ? "#18181b" : n.color;
      const fontWeight = n.level <= 1 ? "600" : "400";
      const fontSize = n.level === 0 ? "13" : "12";
      const label = esc(n.label).slice(0, n.level === 2 ? 34 : 24);

      return `
        <g transform="translate(${n.x}, ${n.y - h / 2})">
          <rect width="${w}" height="${h}" rx="8" fill="${fill}" stroke="${stroke}" stroke-width="${n.level === 1 ? 1.8 : 1.2}" />
          <text x="${n.level === 2 ? 12 : w / 2}" y="${h / 2 + 4}" text-anchor="${n.level === 2 ? "start" : "middle"}" fill="${textFill}" font-family="Pretendard, Noto Sans KR, sans-serif" font-size="${fontSize}" font-weight="${fontWeight}">${label}</text>
        </g>
      `;
    })
    .join("\n");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${totalHeight}" viewBox="0 0 ${totalWidth} ${totalHeight}">
    <rect width="100%" height="100%" fill="#fafbf9" />
    ${edgePaths}
    ${nodeEls}
  </svg>`;
}
