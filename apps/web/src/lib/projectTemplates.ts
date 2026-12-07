export type TemplateId = "node" | "express" | "web";

export interface WorkspaceFile {
  path: string;
  content: string;
}

export interface WorkspaceProjectTemplateHint {
  title: string;
  summary?: string | null;
  tags?: string[];
  initialTemplate?: TemplateId;
}

export const TEMPLATE_LABELS: Record<TemplateId, string> = {
  node: "Node.js",
  express: "Express API",
  web: "HTML / CSS / JS",
};

export function getTemplateFiles(template: TemplateId, title: string): WorkspaceFile[] {
  const slug =
    title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "mini-project";

  if (template === "express") {
    return [
      {
        path: "package.json",
        content: JSON.stringify(
          {
            name: slug,
            version: "1.0.0",
            type: "module",
            scripts: { start: "node server.js", dev: "node server.js" },
            dependencies: { express: "^4.21.0" },
          },
          null,
          2
        ),
      },
      {
        path: "server.js",
        content: `import express from "express";

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", project: ${JSON.stringify(title)} });
});

app.listen(PORT, () => {
  console.log(\`Server running on http://localhost:\${PORT}\`);
});
`,
      },
    ];
  }

  if (template === "web") {
    return [
      {
        path: "index.html",
        content: `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${title}</title>
    <link rel="stylesheet" href="styles.css" />
  </head>
  <body>
    <main class="app">
      <h1>${title}</h1>
      <p>Start editing <code>index.html</code>, <code>styles.css</code>, and <code>app.js</code>.</p>
      <button id="counter-btn">Clicks: 0</button>
    </main>
    <script src="app.js"></script>
  </body>
</html>
`,
      },
      {
        path: "styles.css",
        content: `* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: system-ui, -apple-system, sans-serif;
  background: #09090b;
  color: #f4f4f5;
  display: grid;
  place-items: center;
  min-height: 100vh;
}
.app {
  text-align: center;
  padding: 2rem;
  border: 1px solid #27272a;
  border-radius: 1rem;
  background: #18181b;
}
button {
  margin-top: 1rem;
  padding: 0.6rem 1.2rem;
  border-radius: 0.5rem;
  border: none;
  background: #059669;
  color: white;
  font-weight: 600;
  cursor: pointer;
}
`,
      },
      {
        path: "app.js",
        content: `let count = 0;
const btn = document.getElementById("counter-btn");

btn?.addEventListener("click", () => {
  count += 1;
  btn.textContent = \`Clicks: \${count}\`;
});
`,
      },
    ];
  }

  return [
    {
      path: "package.json",
      content: JSON.stringify(
        { name: slug, version: "1.0.0", type: "module", scripts: { start: "node index.js" } },
        null,
        2
      ),
    },
    {
      path: "index.js",
      content: `// ${title}
// Create new files and folders in the Explorer, or run commands in the Console below.

console.log("Hello from ${title.replace(/"/g, '\\"')}!");
`,
    },
  ];
}

export function inferDefaultTemplate(project: WorkspaceProjectTemplateHint): TemplateId {
  if (project.initialTemplate) return project.initialTemplate;
  const haystack = `${project.title} ${project.summary ?? ""} ${(project.tags ?? []).join(" ")}`.toLowerCase();
  if (/\b(express|rest|api|server|backend)\b/.test(haystack)) return "express";
  if (/\b(html|css|dom|frontend)\b/.test(haystack)) return "web";
  return "node";
}
