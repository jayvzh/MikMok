const playbackStatusLabels: Record<string, string> = {
  direct: "直接播放",
  ready: "已就绪",
  needs_transcode: "待转码",
  processing: "处理中",
  failed: "转码失败",
  remote: "远程视频"
};

const videoSourceTypeLabels: Record<string, string> = {
  local: "本地视频",
  mytube: "MyTube"
};

const scanStatusLabels: Record<string, string> = {
  scanning: "扫描中",
  ready: "已就绪",
  empty: "空目录",
  failed: "扫描失败"
};

const jobStatusLabels: Record<string, string> = {
  queued: "排队中",
  running: "执行中",
  succeeded: "已完成",
  failed: "失败"
};

const jobTypeLabels: Record<string, string> = {
  transcode: "转码"
};

const healthStatusLabels: Record<string, string> = {
  ok: "正常"
};

function lookup(labels: Record<string, string>, value: string): string {
  return labels[value] ?? value;
}

export function formatPlaybackStatus(status: string): string {
  return lookup(playbackStatusLabels, status);
}

export function formatVideoSourceType(sourceType: string): string {
  return lookup(videoSourceTypeLabels, sourceType);
}

export function formatScanStatus(status: string): string {
  return lookup(scanStatusLabels, status);
}

export function formatJobStatus(status: string): string {
  return lookup(jobStatusLabels, status);
}

export function formatJobType(type: string): string {
  return lookup(jobTypeLabels, type);
}

export function formatHealthStatus(status: string): string {
  return lookup(healthStatusLabels, status);
}

export function formatDurationSeconds(durationSeconds: number | null | undefined): string {
  return durationSeconds == null ? "时长未知" : `${Math.round(durationSeconds)}秒`;
}

export function formatTimestamp(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString("zh-CN", { hour12: false });
}
