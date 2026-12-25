import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";

import { apiRequest } from "../api/client";
import { formatDurationSeconds, formatPlaybackStatus, formatVideoSourceType } from "../i18n";
import type { FeedVideo } from "../store/uiStore";

export function CollectionDetailPage() {
  const navigate = useNavigate();
  const { id } = useParams();
  const [folderName, setFolderName] = useState<string | null>(null);
  const [videos, setVideos] = useState<FeedVideo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    if (!id) {
      return;
    }

    let cancelled = false;

    async function loadFolderVideos() {
      setIsLoading(true);

      try {
        const [folders, folderVideos] = await Promise.all([
          apiRequest<Array<{ id: string; name: string }>>("/favorite-folders"),
          apiRequest<FeedVideo[]>(`/videos/feed?filter=${encodeURIComponent(`folder:${id}`)}`)
        ]);

        if (cancelled) {
          return;
        }

        const currentFolder = folders.find((folder) => folder.id === id);
        setFolderName(currentFolder?.name ?? "收藏夹");
        setVideos(folderVideos);
        setError(null);
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : "加载收藏夹内容失败，请稍后重试。");
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    void loadFolderVideos();

    return () => {
      cancelled = true;
    };
  }, [id]);

  async function handleRemove(folderId: string, videoId: string) {
    try {
      await apiRequest(`/favorite-folders/${folderId}/items/${encodeURIComponent(videoId)}`, {
        method: "DELETE"
      });
      setVideos((current) => current.filter((video) => video.id !== videoId));
    } catch (removeError) {
      setError(removeError instanceof Error ? removeError.message : "移除视频失败，请重试。");
    }
  }

  return (
    <section className="panel-page">
      <div className="section-header">
        <div>
          <p className="eyebrow">收藏夹</p>
          <h2>{folderName ?? "收藏夹内容"}</h2>
          <p className="sheet-copy">从这里播放或移除收藏夹中的视频。</p>
        </div>
        <span className="pill">{videos.length} 个视频</span>
      </div>

      <div className="stack-list">
        {error ? (
          <article className="list-card">
            <p>{error}</p>
          </article>
        ) : null}

        {isLoading ? (
          <article className="list-card">
            <p>正在加载收藏夹内容...</p>
          </article>
        ) : null}

        {!isLoading && videos.length === 0 ? (
          <article className="list-card">
            <div>
              <h3>收藏夹还是空的</h3>
              <p className="list-card__path">在信息流中点击书签按钮，即可把视频加入这个收藏夹。</p>
            </div>
          </article>
        ) : null}

        {videos.map((video) => (
          <article key={video.id} className="list-card folder-video-card">
            {video.thumbnailSmUrl ? (
              <img alt={video.title} className="folder-video-page__thumb" loading="lazy" src={video.thumbnailSmUrl} />
            ) : null}
            <div className="folder-video-card__body">
              <h3>{video.title}</h3>
              <p className="list-card__path">{video.sourceName}</p>
              <p className="list-card__path">
                {formatDurationSeconds(video.durationSeconds)}
                {video.width && video.height ? ` · ${video.width}×${video.height}` : ""}
              </p>
            </div>
            <div className="folder-video-page__meta">
              <span className="pill">{formatVideoSourceType(video.sourceType)}</span>
              <span className="pill">{formatPlaybackStatus(video.playbackStatus)}</span>
              <button
                className="action-chip"
                onClick={() => {
                  if (id) {
                    void handleRemove(id, video.id);
                  }
                }}
                type="button"
              >
                移除
              </button>
              <button
                className="action-chip action-chip--primary"
                onClick={() => {
                  navigate(`/feed?video=${encodeURIComponent(video.id)}`);
                }}
                type="button"
              >
                播放
              </button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
