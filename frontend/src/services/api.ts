import {
  AnalyzeRequest,
  AnalyzeStreamEvent,
  ApiErrorResponse,
  ApplyFixRequest,
  ApplyFixResponse,
  ChatRequest,
  CliAvailability,
  CliErrorCode,
  CliTestRequest,
  CliTestResponse,
  DirectoryListResponse,
  GitHubCliStatus,
  GitHubExportRequest,
  GitHubExportResponse,
  RepoBranchesResponse,
  ReviewAnalysis,
  RemediationPlanRequest,
  RemediationPlanResponse,
  ReviewSessionPatchRequest,
  ReviewSessionState,
} from '../types/review';

export class ApiError extends Error {
  readonly code?: CliErrorCode;
  readonly details?: string;
  readonly hint?: string;
  readonly status?: number;

  constructor(
    message: string,
    options?: { code?: CliErrorCode; details?: string; hint?: string; status?: number }
  ) {
    super(message);
    this.name = 'ApiError';
    this.code = options?.code;
    this.details = options?.details;
    this.hint = options?.hint;
    this.status = options?.status;
  }
}

async function parseErrorResponse(res: Response, fallbackMessage: string): Promise<ApiError> {
  try {
    const data = (await res.json()) as Partial<ApiErrorResponse>;
    return new ApiError(data.error || fallbackMessage, {
      code: data.code,
      details: data.details,
      hint: data.hint,
      status: res.status,
    });
  } catch {
    return new ApiError(fallbackMessage, { status: res.status });
  }
}

export async function fetchHealth(
  refresh = false
): Promise<{ status: string; clis: CliAvailability }> {
  const query = refresh ? '?refresh=true' : '';
  const res = await fetch(`/api/health${query}`);
  if (!res.ok) throw new ApiError('Backend local indisponível', { status: res.status });
  return res.json();
}

export async function testCliConnection(
  payload: CliTestRequest,
  signal?: AbortSignal
): Promise<CliTestResponse> {
  const res = await fetch('/api/cli/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) {
    throw await parseErrorResponse(res, 'Falha ao testar o CLI local.');
  }
  return (await res.json()) as CliTestResponse;
}

export async function listDirectories(
  dir?: string,
  showHidden = false
): Promise<DirectoryListResponse> {
  const params = new URLSearchParams();
  if (dir?.trim()) params.set('dir', dir.trim());
  if (showHidden) params.set('showHidden', 'true');
  const query = params.toString();
  const res = await fetch(`/api/fs/list${query ? `?${query}` : ''}`);
  if (!res.ok) {
    throw await parseErrorResponse(res, 'Falha ao listar diretórios.');
  }
  return (await res.json()) as DirectoryListResponse;
}

export async function fetchGitBranches(repoPath: string): Promise<RepoBranchesResponse> {
  const params = new URLSearchParams({ repoPath });
  const res = await fetch(`/api/git/branches?${params.toString()}`);
  if (!res.ok) {
    throw await parseErrorResponse(res, 'Falha ao buscar branches do repositório.');
  }
  return (await res.json()) as RepoBranchesResponse;
}

export async function analyzeRepository(
  payload: AnalyzeRequest,
  signal?: AbortSignal
): Promise<ReviewAnalysis> {
  const res = await fetch('/api/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) {
    throw await parseErrorResponse(res, 'Falha ao executar análise.');
  }
  return (await res.json()) as ReviewAnalysis;
}

export async function analyzeRepositoryStream(
  payload: AnalyzeRequest,
  onEvent: (event: AnalyzeStreamEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch('/api/analyze/stream', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    throw await parseErrorResponse(res, 'Falha ao iniciar análise em streaming.');
  }

  if (!res.body) {
    throw new ApiError('Stream SSE indisponível na resposta do servidor.', {
      status: res.status,
    });
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const dispatchFrame = (rawFrame: string) => {
    const lines = rawFrame.split('\n');
    const dataLines: string[] = [];
    for (const line of lines) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return;
    const jsonText = dataLines.join('\n').trim();
    if (!jsonText) return;
    try {
      const parsed = JSON.parse(jsonText) as AnalyzeStreamEvent;
      onEvent(parsed);
    } catch {
      // Ignora frame malformado/incompleto
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (value) {
        buffer += decoder.decode(value, { stream: !done }).replace(/\r\n/g, '\n');

        let boundaryIdx = buffer.indexOf('\n\n');
        while (boundaryIdx !== -1) {
          const frame = buffer.slice(0, boundaryIdx);
          buffer = buffer.slice(boundaryIdx + 2);
          dispatchFrame(frame);
          boundaryIdx = buffer.indexOf('\n\n');
        }
      }

      if (done) {
        const tail = decoder.decode();
        if (tail) {
          buffer += tail.replace(/\r\n/g, '\n');
        }
        if (buffer.trim()) {
          dispatchFrame(buffer);
        }
        break;
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignora
    }
  }
}

export async function sendChatMessage(
  payload: ChatRequest,
  signal?: AbortSignal
): Promise<{ answer: string }> {
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) {
    throw await parseErrorResponse(res, 'Falha ao consultar o CLI local.');
  }
  return (await res.json()) as { answer: string };
}

export async function fetchReviewSession(
  analysisId: string,
  signal?: AbortSignal
): Promise<ReviewSessionState> {
  const res = await fetch(`/api/reviews/${encodeURIComponent(analysisId)}/session`, {
    signal,
  });
  if (!res.ok) {
    throw await parseErrorResponse(res, 'Falha ao carregar sessão de revisão.');
  }
  return (await res.json()) as ReviewSessionState;
}

export async function patchReviewSession(
  analysisId: string,
  patch: ReviewSessionPatchRequest,
  signal?: AbortSignal
): Promise<ReviewSessionState> {
  const res = await fetch(`/api/reviews/${encodeURIComponent(analysisId)}/session`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
    signal,
  });
  if (!res.ok) {
    throw await parseErrorResponse(res, 'Falha ao atualizar sessão de revisão.');
  }
  return (await res.json()) as ReviewSessionState;
}

export async function applyFindingFix(
  analysisId: string,
  payload: ApplyFixRequest,
  signal?: AbortSignal
): Promise<ApplyFixResponse> {
  const res = await fetch(`/api/reviews/${encodeURIComponent(analysisId)}/apply-fix`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) {
    throw await parseErrorResponse(res, 'Falha ao aplicar correção na working tree.');
  }
  return (await res.json()) as ApplyFixResponse;
}

export async function fetchGitHubExportStatus(
  analysisId: string,
  repoPath: string,
  signal?: AbortSignal
): Promise<GitHubCliStatus> {
  const params = new URLSearchParams({ repoPath });
  const res = await fetch(
    `/api/reviews/${encodeURIComponent(analysisId)}/export/github/status?${params.toString()}`,
    { signal }
  );
  if (!res.ok) {
    throw await parseErrorResponse(res, 'Falha ao verificar status do GitHub CLI.');
  }
  return (await res.json()) as GitHubCliStatus;
}

export async function publishGitHubReview(
  analysisId: string,
  payload: GitHubExportRequest,
  signal?: AbortSignal
): Promise<GitHubExportResponse> {
  const res = await fetch(`/api/reviews/${encodeURIComponent(analysisId)}/export/github`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) {
    throw await parseErrorResponse(res, 'Falha ao publicar review no GitHub.');
  }
  return (await res.json()) as GitHubExportResponse;
}

export async function generateRemediationPrompt(analysisId: string, payload: RemediationPlanRequest, signal?: AbortSignal): Promise<RemediationPlanResponse> {
  const res = await fetch(`/api/reviews/${encodeURIComponent(analysisId)}/remediation-plan`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal,
  });
  if (!res.ok) throw await parseErrorResponse(res, 'Falha ao gerar prompt de correção.');
  return await res.json() as RemediationPlanResponse;
}
