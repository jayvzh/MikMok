import { FormEvent, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";

import { apiRequest } from "../api/client";

type FavoriteFolder = {
  id: string;
  name: string;
  videoCount: number;
};

export function CollectionsPage() {
  const navigate = useNavigate();
  const [folders, setFolders] = useState<FavoriteFolder[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [newName, setNewName] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function loadFolders() {
      setIsLoading(true);

      try {
        const result = await apiRequest<FavoriteFolder[]>("/favorite-folders");

        if (!cancelled) {
          setFolders(result);
          setError(null);
        }
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : "加载收藏夹失败，请稍后重试。");
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    void loadFolders();

    return () => {
      cancelled = true;
    };
  }, []);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsSubmitting(true);
    setError(null);

    try {
      const created = await apiRequest<FavoriteFolder>("/favorite-folders", {
        method: "POST",
        body: JSON.stringify({ name: newName })
      });

      setFolders((current) => [...current, created]);
      setFeedback(`已创建收藏夹「${created.name}」。`);
      setNewName("");
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : "创建收藏夹失败，请重试。");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleRename(folderId: string) {
    setError(null);

    try {
      const updated = await apiRequest<FavoriteFolder>(`/favorite-folders/${folderId}`, {
        method: "PATCH",
        body: JSON.stringify({ name: editingName })
      });

      setFolders((current) => current.map((folder) => (folder.id === folderId ? updated : folder)));
      setFeedback(`已重命名为「${updated.name}」。`);
      setEditingId(null);
    } catch (renameError) {
      setError(renameError instanceof Error ? renameError.message : "重命名收藏夹失败，请重试。");
    }
  }

  async function handleDelete(folderId: string) {
    setError(null);

    try {
      await apiRequest(`/favorite-folders/${folderId}`, { method: "DELETE" });
      const folderName = folders.find((folder) => folder.id === folderId)?.name ?? "收藏夹";
      setFolders((current) => current.filter((folder) => folder.id !== folderId));
      setFeedback(`已删除收藏夹「${folderName}」，其中的视频仍在「全部视频」中。`);
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "删除收藏夹失败，请重试。");
    }
  }

  return (
    <section className="panel-page">
      <div className="section-header">
        <div>
          <p className="eyebrow">收藏夹</p>
          <h2>自定义收藏夹</h2>
          <p className="sheet-copy">按主题整理视频。一个视频可以同时在多个收藏夹里，与「收藏」互相独立。</p>
        </div>
        <span className="pill">{folders.length} 个收藏夹</span>
      </div>

      <form className="mounts-page__composer" onSubmit={(event) => void handleCreate(event)}>
        <div className="form-stack">
          <label className="field">
            新收藏夹名称
            <input
              onChange={(event) => setNewName(event.target.value)}
              placeholder="例如：周末必看、教程合集"
              required
              value={newName}
            />
          </label>
        </div>
        <button className="action-chip action-chip--primary" disabled={isSubmitting || !newName.trim()} type="submit">
          {isSubmitting ? "创建中..." : "创建收藏夹"}
        </button>
      </form>

      <div className="stack-list">
        {error ? (
          <article className="mounts-page__notice">
            <p>{error}</p>
          </article>
        ) : null}
        {feedback ? (
          <article className="mounts-page__notice">
            <p>{feedback}</p>
          </article>
        ) : null}
        {isLoading ? (
          <article className="list-card">
            <p>正在加载收藏夹...</p>
          </article>
        ) : null}
        {!isLoading && folders.length === 0 ? (
          <article className="list-card">
            <div>
              <h3>还没有收藏夹</h3>
              <p className="list-card__path">创建收藏夹后，在信息流中点击书签按钮即可把视频加入收藏夹。</p>
            </div>
          </article>
        ) : null}

        {folders.map((folder) => (
          <article key={folder.id} className="mounts-page__item">
            <div className="mounts-page__meta">
              {editingId === folder.id ? (
                <form
                  className="form-stack"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void handleRename(folder.id);
                  }}
                >
                  <label className="field">
                    收藏夹名称
                    <input
                      autoFocus
                      onChange={(event) => setEditingName(event.target.value)}
                      required
                      value={editingName}
                    />
                  </label>
                  <div className="folder-browser__actions">
                    <button className="action-chip action-chip--primary" type="submit">
                      保存
                    </button>
                    <button
                      className="action-chip"
                      onClick={() => {
                        setEditingId(null);
                      }}
                      type="button"
                    >
                      取消
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <h3>{folder.name}</h3>
                  <p className="list-card__path">{folder.videoCount} 个视频</p>
                </>
              )}
            </div>
            {editingId !== folder.id ? (
              <div className="folder-browser__actions">
                <button
                  className="action-chip action-chip--primary"
                  onClick={() => {
                    navigate(`/collections/${folder.id}`);
                  }}
                  type="button"
                >
                  查看视频
                </button>
                <button
                  className="action-chip"
                  onClick={() => {
                    setEditingId(folder.id);
                    setEditingName(folder.name);
                  }}
                  type="button"
                >
                  重命名
                </button>
                <button
                  className="action-chip"
                  onClick={() => void handleDelete(folder.id)}
                  type="button"
                >
                  删除
                </button>
              </div>
            ) : null}
          </article>
        ))}
      </div>
    </section>
  );
}
