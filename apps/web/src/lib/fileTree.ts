export interface TreeNode {
  name: string;
  path: string;
  isDir: boolean;
  children: TreeNode[];
}

export function buildFileTree(filePaths: string[], extraFolders: string[] = []): TreeNode[] {
  const root: TreeNode[] = [];

  const insertPath = (rawPath: string, leafIsDir: boolean) => {
    const parts = rawPath.split("/").filter(Boolean);
    let level = root;
    let acc = "";
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      acc = acc ? `${acc}/${part}` : part;
      const isDir = i < parts.length - 1 ? true : leafIsDir;
      let node = level.find((n) => n.name === part && n.isDir === isDir);
      if (!node) {
        node = { name: part, path: acc, isDir, children: [] };
        level.push(node);
      }
      level = node.children;
    }
  };

  for (const folder of extraFolders) insertPath(folder, true);
  for (const file of filePaths) insertPath(file, false);

  const sortNodes = (nodes: TreeNode[]): TreeNode[] => {
    nodes.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name)));
    for (const n of nodes) if (n.isDir) sortNodes(n.children);
    return nodes;
  };
  return sortNodes(root);
}

export function collectAllDirs(filePaths: string[], extraFolders: string[] = []): Set<string> {
  const dirs = new Set<string>();
  const addAncestors = (p: string, includeSelf: boolean) => {
    const parts = p.split("/").filter(Boolean);
    const limit = includeSelf ? parts.length : parts.length - 1;
    let acc = "";
    for (let i = 0; i < limit; i++) {
      acc = acc ? `${acc}/${parts[i]}` : parts[i];
      dirs.add(acc);
    }
  };
  for (const f of filePaths) addAncestors(f, false);
  for (const d of extraFolders) addAncestors(d, true);
  return dirs;
}
