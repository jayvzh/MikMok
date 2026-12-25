import { FormEvent, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";

import { apiRequest } from "../api/client";

type Category = {
  id: string;
  name: string;
  videoCount: number;
};

export function CategoriesPage() {
  const navigate = useNavigate();
  const [categories, setCategories] = useState<Category[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [newName, setNewName] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function loadCategories() {
      setIsLoading(true);

      try {
        const result = await apiRequest<Category[]>("/categories");

        if (!cancelled) {
          setCategories(result);
          setError(null);
        }
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : "加载分类失败，请稍后重试。");
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    void loadCategories();

    return () => {
      cancelled = true;
    };
  }, []);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsSubmitting(true);
    setError(null);

    try {
      const created = await apiRequest<Category>("/categories", {
        method: "POST",
        body: JSON.stringify({ name: newName })
      });

      setCategories((current) => [...current, created]);
      setFeedback(`已创建分类「${created.name}」。`);
      setNewName("");
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : "创建分类失败，请重试。");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleRename(categoryId: string) {
    setError(null);

    try {
      const updated = await apiRequest<Category>(`/categories/${categoryId}`, {
        method: "PATCH",
        body: JSON.stringify({ name: editingName })
      });

      setCategories((current) => current.map((category) => (category.id === categoryId ? updated : category)));
      setFeedback(`已重命名为「${updated.name}」。`);
      setEditingId(null);
    } catch (renameError) {
      setError(renameError instanceof Error ? renameError.message : "重命名分类失败，请重试。");
    }
  }

  async function handleDelete(categoryId: string) {
    setError(null);

    try {
      await apiRequest(`/categories/${categoryId}`, { method: "DELETE" });
      const categoryName = categories.find((category) => category.id === categoryId)?.name ?? "分类";
      setCategories((current) => current.filter((category) => category.id !== categoryId));
      setFeedback(`已删除分类「${categoryName}」，其中的视频不受影响。`);
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "删除分类失败，请重试。");
    }
  }

  return (
    <section className="panel-page">
      <div className="section-header">
        <div>
          <p className="eyebrow">分类</p>
          <h2>视频分类</h2>
          <p className="sheet-copy">分类只是逻辑归类，不会移动原始文件。一个视频可以属于多个分类。</p>
        </div>
        <span className="pill">{categories.length} 个分类</span>
      </div>

      <form className="mounts-page__composer" onSubmit={(event) => void handleCreate(event)}>
        <div className="form-stack">
          <label className="field">
            新分类名称
            <input
              onChange={(event) => setNewName(event.target.value)}
              placeholder="例如：旅行、美食"
              required
              value={newName}
            />
          </label>
        </div>
        <button className="action-chip action-chip--primary" disabled={isSubmitting || !newName.trim()} type="submit">
          {isSubmitting ? "创建中..." : "创建分类"}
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
            <p>正在加载分类...</p>
          </article>
        ) : null}
        {!isLoading && categories.length === 0 ? (
          <article className="list-card">
            <div>
              <h3>还没有分类</h3>
              <p className="list-card__path">创建分类后，在信息流的视频详情面板里即可把视频归入分类。</p>
            </div>
          </article>
        ) : null}

        {categories.map((category) => (
          <article key={category.id} className="mounts-page__item">
            <div className="mounts-page__meta">
              {editingId === category.id ? (
                <form
                  className="form-stack"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void handleRename(category.id);
                  }}
                >
                  <label className="field">
                    分类名称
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
                  <h3>{category.name}</h3>
                  <p className="list-card__path">{category.videoCount} 个视频</p>
                </>
              )}
            </div>
            {editingId !== category.id ? (
              <div className="folder-browser__actions">
                <button
                  className="action-chip action-chip--primary"
                  onClick={() => {
                    navigate(`/feed?filter=${encodeURIComponent(`category:${category.id}`)}`);
                  }}
                  type="button"
                >
                  播放
                </button>
                <button
                  className="action-chip"
                  onClick={() => {
                    setEditingId(category.id);
                    setEditingName(category.name);
                  }}
                  type="button"
                >
                  重命名
                </button>
                <button
                  className="action-chip"
                  onClick={() => void handleDelete(category.id)}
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
