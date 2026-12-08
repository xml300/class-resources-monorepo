import { useState, type FormEvent } from "react";
import { CheckCircle2, DownloadCloud, ExternalLink, UploadCloud } from "lucide-react";
import {
  PUBLISH_NOW,
  type GithubStatusDTO,
  type PullFromGithubResultDTO,
  type PushToGithubResultDTO,
  type ResourceDTO,
} from "@repo/shared";
import { api } from "../lib/api";
import { slugifyFolderName } from "../lib/folderUpload";
import { isGithubRepoUrl } from "../lib/resourceUtils";
import { AdminAlert, AdminButton, AdminModal, adminInputClass, adminLabelClass } from "./admin/AdminUI";

export type GithubSyncModalProps =
  | {
      mode: "push";
      resource: ResourceDTO;
      dayNumber: number;
      githubStatus: GithubStatusDTO | null;
      onClose: () => void;
      onDone: (result: PushToGithubResultDTO) => void;
    }
  | {
      mode: "pull";
      resource?: ResourceDTO | null;
      dayId: string;
      dayNumber: number;
      githubStatus: GithubStatusDTO | null;
      onClose: () => void;
      onDone: (result: PullFromGithubResultDTO) => void;
    };

export function GithubSyncModal(props: GithubSyncModalProps) {
  const { mode, dayNumber, githubStatus, onClose } = props;
  const resource = props.resource ?? null;
  const isPush = mode === "push";
  const isImportNew = !isPush && !resource;

  const defaultSlug = resource ? slugifyFolderName(resource.title) || "code-folder" : "";
  const [title, setTitle] = useState(resource?.title ?? "");
  const [description, setDescription] = useState(resource?.description ?? "");
  const [repoUrl, setRepoUrl] = useState(
    resource?.githubRepoUrl ??
      (isGithubRepoUrl(resource?.url) ? resource!.url! : null) ??
      githubStatus?.defaultRepoUrl ??
      ""
  );
  const [branch, setBranch] = useState(resource?.githubBranch ?? githubStatus?.defaultBranch ?? "main");
  const [targetPath, setTargetPath] = useState(
    resource?.githubPath ??
      (isPush ? `day-${String(dayNumber).padStart(2, "0")}/${defaultSlug}` : "")
  );
  const [commitMessage, setCommitMessage] = useState(
    resource ? `Day ${dayNumber}: ${resource.title}` : ""
  );
  const [runCommand, setRunCommand] = useState(resource?.runCommand ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<PushToGithubResultDTO | PullFromGithubResultDTO | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (props.mode === "push") {
        const res = await api.pushResourceToGithub(props.resource.id, {
          repoUrl: repoUrl.trim(),
          branch: branch.trim() || undefined,
          targetPath: targetPath.trim(),
          commitMessage: commitMessage.trim() || undefined,
        });
        setResult(res);
        props.onDone(res);
      } else {
        const res = props.resource
          ? await api.pullResourceFromGithub(props.resource.id, {
              repoUrl: repoUrl.trim(),
              branch: branch.trim() || undefined,
              targetPath: targetPath.trim(),
            })
          : await api.importGithubResource(props.dayId, {
              title: title.trim() || undefined,
              description: description.trim() || null,
              repoUrl: repoUrl.trim(),
              branch: branch.trim() || undefined,
              targetPath: targetPath.trim(),
              runCommand: runCommand.trim() || null,
              publishedAt: PUBLISH_NOW,
            });
        setResult(res);
        props.onDone(res);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to ${mode} GitHub`);
    } finally {
      setBusy(false);
    }
  };

  const modalTitle = isPush
    ? "Push to GitHub"
    : resource
      ? "Pull & Sync from GitHub"
      : `Import Code Folder from GitHub (Day ${dayNumber})`;

  return (
    <AdminModal open onClose={onClose} title={modalTitle} maxWidthClass="max-w-lg">
      <form onSubmit={handleSubmit} className="space-y-4 overflow-y-auto px-6 py-5">
        {resource && (
          <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 px-3.5 py-2.5 text-xs text-zinc-300">
            <span className="font-semibold text-zinc-100">{resource.title}</span>
            <span className="text-zinc-500">
              {" • "}
              {isPush
                ? (resource.fileCount ?? 0) > 0
                  ? `${resource.fileCount} files`
                  : "1 code snippet"
                : "Replaces current folder files with latest commit from GitHub"}
            </span>
          </div>
        )}

        {githubStatus && !githubStatus.configured && (
          <AdminAlert tone="warning">
            <strong>GITHUB_TOKEN</strong> is not configured on the API server.{" "}
            {isPush
              ? "Add a GitHub Personal Access Token (with Contents: Read & Write) to apps/api/.env to enable pushing."
              : "Public repositories can still be pulled (rate-limited), or add a token to apps/api/.env for private repos."}
          </AdminAlert>
        )}

        {error && <AdminAlert tone="error">{error}</AdminAlert>}

        {result && (
          <div className="rounded-xl border border-emerald-800/60 bg-emerald-950/40 p-3.5 text-xs text-emerald-200">
            <div className="flex items-center gap-2 font-semibold text-emerald-300">
              <CheckCircle2 className="h-4 w-4" />
              {"filesPushed" in result
                ? `Pushed ${result.filesPushed} ${result.filesPushed === 1 ? "file" : "files"} to ${result.owner}/${result.repo} (${result.branch})`
                : `Synced ${result.filesPulled} ${result.filesPulled === 1 ? "file" : "files"} from ${result.owner}/${result.repo} (${result.branch})`}
            </div>
            {"skippedCount" in result && result.skippedCount > 0 && (
              <p className="mt-1 text-[11px] text-emerald-200/80">
                Skipped {result.skippedCount} ignored/binary {result.skippedCount === 1 ? "file" : "files"}.
              </p>
            )}
            {"runCommand" in result && result.runCommand && (
              <p className="mt-1 text-[11px] text-emerald-200/80">
                Run command: <code className="rounded bg-zinc-900 px-1.5 py-0.5 text-emerald-300">{result.runCommand}</code>
              </p>
            )}
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <a href={result.folderUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-emerald-300 underline hover:text-emerald-200">
                Open folder on GitHub <ExternalLink className="h-3 w-3" />
              </a>
              <a href={result.commitUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-mono text-zinc-300 underline hover:text-zinc-100">
                {result.commitSha.slice(0, 7)} <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          </div>
        )}

        <div>
          <label className={adminLabelClass}>GitHub Repository URL</label>
          <input
            type="text"
            required
            value={repoUrl}
            onChange={(e) => setRepoUrl(e.target.value)}
            placeholder="https://github.com/owner/repo"
            className={`${adminInputClass} font-mono text-xs`}
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className={adminLabelClass}>Branch</label>
            <input type="text" value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="main" className={`${adminInputClass} font-mono text-xs`} />
          </div>
          <div>
            <label className={adminLabelClass}>Folder Path in Repo</label>
            <input type="text" value={targetPath} onChange={(e) => setTargetPath(e.target.value)} placeholder="day-04/express-starter" className={`${adminInputClass} font-mono text-xs`} />
          </div>
        </div>

        {isPush ? (
          <div>
            <label className={adminLabelClass}>Commit Message</label>
            <input type="text" value={commitMessage} onChange={(e) => setCommitMessage(e.target.value)} placeholder={`Day ${dayNumber}: Update code`} className={adminInputClass} />
          </div>
        ) : (
          isImportNew && (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className={adminLabelClass}>Resource Title (optional)</label>
                  <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Defaults to folder/repo name" className={adminInputClass} />
                </div>
                <div>
                  <label className={adminLabelClass}>Run Command (optional)</label>
                  <input type="text" value={runCommand} onChange={(e) => setRunCommand(e.target.value)} placeholder="Auto-detected if blank" className={`${adminInputClass} font-mono text-xs`} />
                </div>
              </div>
              <div>
                <label className={adminLabelClass}>Description (optional)</label>
                <input type="text" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Short summary of this code example" className={adminInputClass} />
              </div>
            </>
          )
        )}

        <div className="flex items-center justify-end gap-2 border-t border-zinc-800 pt-4">
          <AdminButton type="button" variant="secondary" onClick={onClose}>
            {result ? "Done" : "Cancel"}
          </AdminButton>
          <AdminButton
            type="submit"
            variant="primary"
            loading={busy}
            disabled={isPush && githubStatus?.configured === false}
          >
            {!busy && (isPush ? <UploadCloud className="h-4 w-4" /> : <DownloadCloud className="h-4 w-4" />)}
            {busy ? (isPush ? "Pushing..." : "Pulling...") : isPush ? "Push to GitHub" : resource ? "Pull Latest" : "Import Folder"}
          </AdminButton>
        </div>
      </form>
    </AdminModal>
  );
}

export const PushToGithubModal = (p: {
  resource: ResourceDTO;
  dayNumber: number;
  githubStatus: GithubStatusDTO | null;
  onClose: () => void;
  onPushed: (r: PushToGithubResultDTO) => void;
}) => <GithubSyncModal mode="push" {...p} onDone={p.onPushed} />;

export const PullFromGithubModal = (p: {
  resource?: ResourceDTO | null;
  dayId: string;
  dayNumber: number;
  githubStatus: GithubStatusDTO | null;
  onClose: () => void;
  onPulled: (r: PullFromGithubResultDTO) => void;
}) => <GithubSyncModal mode="pull" {...p} onDone={p.onPulled} />;
