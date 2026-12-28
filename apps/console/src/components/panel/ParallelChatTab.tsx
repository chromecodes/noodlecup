import { useMemo, useState } from "react";
import { MessagesSquare, Plus } from "lucide-react";
import type {
  GitStatus,
  OpenInAppInput,
  ProfileDiscovery,
  ProfileRecord,
  ProjectRecord,
  ThreadRecord,
} from "@noodlecup/domain";
import { formatMessageWithAttachments, type DraftAttachment } from "../../lib/attachments.js";
import type { FileReference } from "../../lib/fileLinks.js";
import { useThreadSession } from "../../state/useThreadSession.js";
import type { FileLinkContext, OpenFileInPanelHandler, OpenInAppHandler } from "../FileReferenceLink.js";
import { Composer } from "../Composer.js";
import { ComposerStatusBar } from "../ComposerStatusBar.js";
import { Timeline } from "../Timeline.js";
import { Button } from "../ui/button.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, toSelectItems } from "../ui/select.js";

/**
 * Side-by-side thread workbench (blueprint §4.2): pick any existing thread or
 * start a new parallel one, then run a *second* full conversation without
 * touching the main workspace thread. Zero duplicated chat UI — it mounts the
 * exact same `<Timeline>`, `<Composer>`, and `<ComposerStatusBar>` through the
 * lightweight `useThreadSession` controller.
 */
export function ParallelChatTab({
  threadId,
  threads,
  projects,
  profiles,
  discoveries,
  discoverLoading,
  gitStatuses,
  onSelectThread,
  onCreateParallel,
  onEnsureDiscovered,
  onError,
  onOpenFileInPanel,
  onOpenFileReference,
  onOpenThread,
  onOpenUrl,
}: {
  threadId: string | null;
  threads: ThreadRecord[];
  projects: ProjectRecord[];
  profiles: ProfileRecord[];
  discoveries: Record<string, ProfileDiscovery>;
  discoverLoading: ReadonlySet<string>;
  gitStatuses: Record<string, GitStatus>;
  /** Point this tab at another existing thread. */
  onSelectThread: (threadId: string) => void;
  /** Shell creates a fresh thread and opens it in a new panel tab. */
  onCreateParallel: () => void;
  onEnsureDiscovered: () => void;
  onError: (message: string) => void;
  onOpenFileInPanel?: OpenFileInPanelHandler;
  onOpenFileReference?: OpenInAppHandler;
  onOpenThread?: (threadId: string) => void;
  onOpenUrl?: (url: string) => void;
}) {
  const session = useThreadSession(threadId, onError);
  const [composer, setComposer] = useState("");
  const [attachments, setAttachments] = useState<DraftAttachment[]>([]);

  const linkProjectId =
    session.thread?.projectId ?? threads.find((t) => t.id === threadId)?.projectId ?? null;
  const project = useMemo(
    () => (linkProjectId ? projects.find((p) => p.id === linkProjectId) ?? null : null),
    [projects, linkProjectId],
  );
  const gitStatus = linkProjectId ? gitStatuses[linkProjectId] ?? null : null;
  const activeProfile = profiles.find((p) => p.id === session.thread?.profileId) ?? null;
  // File links inside this tab belong to THIS thread/project, not the main workspace thread.
  const fileLinkContext: FileLinkContext = {
    ...(threadId ? { threadId } : {}),
    ...(linkProjectId ? { projectId: linkProjectId } : {}),
  };
  const handleOpenFileInPanel = onOpenFileInPanel
    ? (ref: FileReference) => onOpenFileInPanel(ref, fileLinkContext)
    : undefined;
  const handleOpenFileReference = onOpenFileReference
    ? (app: OpenInAppInput["app"], ref: FileReference) => onOpenFileReference(app, ref, fileLinkContext)
    : undefined;

  const handleSend = async () => {
    const payload = formatMessageWithAttachments(composer, attachments);
    if (!payload) return;
    const prevComposer = composer;
    const prevAttachments = attachments;
    setComposer("");
    setAttachments([]);
    try {
      await session.send(payload);
      for (const att of prevAttachments) {
        if (att.previewUrl) URL.revokeObjectURL(att.previewUrl);
      }
    } catch (e: unknown) {
      onError(e instanceof Error ? e.message : String(e));
      setComposer(prevComposer);
      setAttachments(prevAttachments);
    }
  };

  if (!threadId) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <MessagesSquare className="h-5 w-5 text-[var(--subtle-foreground)]" />
        <p className="text-xs text-[var(--muted-foreground)]">Run a second conversation side-by-side.</p>
        <Select
          value=""
          onValueChange={(value) => { if (value) onSelectThread(value); }}
          items={toSelectItems([
            { value: "", label: "Choose a thread…" },
            ...threads.map((t) => ({ value: t.id, label: t.title })),
          ])}
        >
          <SelectTrigger aria-label="Choose a thread to mirror" className="w-full max-w-[260px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {threads.map((t) => (
              <SelectItem key={t.id} value={t.id}>
                {t.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button variant="secondary" size="sm" onClick={onCreateParallel}>
          <Plus className="h-3.5 w-3.5" />
          <span>New parallel thread</span>
        </Button>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Thread switcher strip */}
      <div className="flex shrink-0 items-center gap-1.5 border-b border-[var(--border-hairline)] px-2 py-1">
        <Select
          value={threadId}
          onValueChange={(value) => { if (value) onSelectThread(value); }}
          items={toSelectItems([
            ...(threads.some((t) => t.id === threadId)
              ? []
              : [{ value: threadId, label: session.thread?.title ?? "…" }]),
            ...threads.map((t) => ({ value: t.id, label: t.title })),
          ])}
        >
          <SelectTrigger aria-label="Parallel thread" className="h-6 min-w-0 flex-1 px-2 py-0 text-[11px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {threads.map((t) => (
              <SelectItem key={t.id} value={t.id}>
                {t.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button variant="ghost" size="icon-sm" onClick={onCreateParallel} aria-label="New parallel thread" title="New parallel thread">
          <Plus className="h-3.5 w-3.5" />
        </Button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        <Timeline
          items={session.timeline}
          rawEvents={session.rawRecords}
          recordsLength={session.recordsLength}
          isRunning={session.isRunning}
          hasMoreEarlier={session.hasMoreEarlier}
          loadingEarlier={session.loadingEarlier}
          lazyNotice={session.lazyNotice}
          onLoadEarlier={session.loadEarlier}
          onPermission={async (reqId, decision) => { await session.respondPermission(reqId, decision); }}
          onAskAI={(prompt) => setComposer(prompt)}
          projectId={linkProjectId}
          projectRootPath={project?.rootPath ?? null}
          {...(handleOpenFileInPanel ? { onOpenFileInPanel: handleOpenFileInPanel } : {})}
          {...(handleOpenFileReference ? { onOpenFileReference: handleOpenFileReference } : {})}
          {...(onOpenThread ? { onOpenThread } : {})}
          {...(onOpenUrl ? { onOpenUrl } : {})}
          threadError={session.thread?.status === "error" ? session.thread.lastError : null}
        />
        {session.thread ? (
          <>
            <Composer
              value={composer}
              onChange={setComposer}
              onSend={() => void handleSend()}
              onStop={() => void session.cancel().catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)))}
              isRunning={session.isRunning}
              model={session.thread.model ?? ""}
              profiles={profiles}
              activeProfileId={session.thread.profileId}
              discoveries={discoveries}
              discoverLoading={discoverLoading}
              effort={session.thread.effort ?? null}
              onOpenModelSelector={onEnsureDiscovered}
              onSelectModel={({ profileId, model, effort }) => void session.patch({ profileId, model, effort })}
              onEffortChange={(effort) => void session.patch({ effort })}
              attachments={attachments}
              onAttachmentsChange={setAttachments}
            />
            <ComposerStatusBar
              thread={session.thread}
              project={project}
              gitInfo={gitStatus ? { isGitRepo: gitStatus.isGitRepo, branch: gitStatus.branch, detached: gitStatus.detached } : null}
              worktreeLabel={gitStatus?.isGitRepo ? gitStatus.worktreeLabel : null}
              wsState={session.wsState}
              onPatch={(patch) => void session.patch(patch)}
            />
          </>
        ) : (
          <div className="flex items-center justify-center px-4 py-6 text-xs text-[var(--muted-foreground)]">
            Loading thread…
          </div>
        )}
      </div>
    </div>
  );
}
