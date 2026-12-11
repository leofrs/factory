import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, ArrowDownLeft, ArrowRight, ArrowUpRight, ChevronRight,
  Eye, EyeOff, FileCode2, GitBranch, Layers, PanelLeftClose, PanelLeftOpen, PlusCircle, Search, ShieldAlert, X,
} from 'lucide-react';
import type { BlastNode, ReviewAnalysis } from '../types/review';
import { BlastGraph } from './BlastGraph';
import { selectVisibleBlastGraph } from '../utils/blastGraph';

interface BlastRadiusViewProps {
  analysis: ReviewAnalysis;
  selectedFindingId: string | null;
  onSelectFindingId: (id: string | null) => void;
  onJumpToFile: (filePath: string, lineNumber?: number) => void;
}

const tabClass = 'flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500';
const smallButton = 'inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-600 transition hover:border-indigo-300 hover:text-indigo-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:text-indigo-300';

export function BlastRadiusView({ analysis, selectedFindingId, onSelectFindingId, onJumpToFile }: BlastRadiusViewProps) {
  const { nodes } = analysis.blastRadius;
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [tab, setTab] = useState<'findings' | 'details'>('findings');
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= 900);
  const [expandedNodeIds, setExpandedNodeIds] = useState<Set<string>>(() => new Set());
  const [showAllNodes, setShowAllNodes] = useState(false);
  const [nodeSearch, setNodeSearch] = useState('');
  const [nodeFocusRequest, setNodeFocusRequest] = useState<{ ids: string[]; key: string } | null>(null);

  useEffect(() => {
    setExpandedNodeIds(new Set());
    setShowAllNodes(false);
    setNodeSearch('');
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    setNodeFocusRequest(null);
  }, [analysis.id]);

  const activeFinding = analysis.findings.find((finding) => finding.id === selectedFindingId);
  const highlightedNodeIds = useMemo(() => {
    if (!activeFinding) return [];
    const ids = new Set(nodes.map((node) => node.id));
    const path = (activeFinding.exploitPathNodeIds ?? []).filter((id) => ids.has(id));
    // Findings without a path still identify their exact file in the graph.
    if (!path.length) return nodes.filter((node) => node.files.includes(activeFinding.filePath)).map((node) => node.id);
    return path;
  }, [activeFinding, nodes]);

  const effectiveExpandedIds = useMemo(() => {
    if (highlightedNodeIds.length === 0) return expandedNodeIds;
    const next = new Set(expandedNodeIds);
    for (const id of highlightedNodeIds) {
      next.add(id);
    }
    return next;
  }, [expandedNodeIds, highlightedNodeIds]);

  const {
    visibleNodes,
    visibleEdges,
    hiddenCount,
    getHiddenNeighbors,
  } = useMemo(
    () =>
      selectVisibleBlastGraph(
        nodes,
        analysis.blastRadius.edges,
        effectiveExpandedIds,
        showAllNodes
      ),
    [nodes, analysis.blastRadius.edges, effectiveExpandedIds, showAllNodes]
  );

  const visibleNodeIdSet = useMemo(
    () => new Set(visibleNodes.map((node) => node.id)),
    [visibleNodes]
  );

  const selectedNode = nodes.find((node) => node.id === selectedNodeId);
  const selectedEdge = visibleEdges.find((edge) => edge.id === selectedEdgeId);
  const source = nodes.find((node) => node.id === selectedEdge?.from);
  const target = nodes.find((node) => node.id === selectedEdge?.to);
  const changedFiles = new Set(analysis.files.map((file) => file.filePath));
  const focusRequest = useMemo(() => {
    if (selectedFindingId) return { ids: highlightedNodeIds, key: selectedFindingId };
    return nodeFocusRequest;
  }, [selectedFindingId, highlightedNodeIds, nodeFocusRequest]);
  const nodeFindings = selectedNode ? analysis.findings.filter((finding) =>
    selectedNode.files.includes(finding.filePath) || finding.exploitPathNodeIds?.includes(selectedNode.id)
  ) : [];
  const incoming = visibleEdges.filter((edge) => edge.to === selectedNodeId);
  const outgoing = visibleEdges.filter((edge) => edge.from === selectedNodeId);
  const hiddenNeighbors = useMemo(
    () => (selectedNode ? getHiddenNeighbors(selectedNode.id) : []),
    [selectedNode, getHiddenNeighbors]
  );

  const normalizedSearch = nodeSearch.trim().toLocaleLowerCase();
  const searchedNodes = useMemo(() => {
    if (!normalizedSearch) return [];
    return nodes.filter((node) =>
      `${node.label} ${node.sublabel} ${node.files.join(' ')}`
        .toLocaleLowerCase()
        .includes(normalizedSearch)
    );
  }, [nodes, normalizedSearch]);

  const selectNode = (id: string | null) => {
    setSelectedNodeId(id);
    setSelectedEdgeId(null);
    if (id) { setTab('details'); setSidebarOpen(true); }
  };
  const selectEdge = (id: string) => {
    setSelectedEdgeId(id);
    setSelectedNodeId(null);
    setTab('details');
    setSidebarOpen(true);
  };
  const clearSelection = () => {
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    setNodeFocusRequest(null);
    onSelectFindingId(null);
  };
  const handleSelectSearchNode = (node: BlastNode) => {
    if (!visibleNodeIdSet.has(node.id)) {
      setExpandedNodeIds((prev) => {
        const next = new Set(prev);
        next.add(node.id);
        return next;
      });
    }
    onSelectFindingId(null);
    selectNode(node.id);
    setNodeFocusRequest({ ids: [node.id], key: `node:${node.id}:${Date.now()}` });
  };
  const handleExpandHiddenNeighbors = () => {
    if (!selectedNode || hiddenNeighbors.length === 0) return;
    setExpandedNodeIds((prev) => {
      const next = new Set(prev);
      for (const neighbor of hiddenNeighbors) {
        next.add(neighbor.id);
      }
      return next;
    });
  };

  const fileLinks = (node: BlastNode) => <div className="space-y-2">{node.files.map((file) => <div key={file} className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-950/50"><div className="break-all font-mono text-[11px] leading-relaxed text-slate-700 dark:text-slate-300">{file}</div>{changedFiles.has(file) ? <button type="button" className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400" onClick={() => onJumpToFile(file)}><FileCode2 className="h-3 w-3" />Abrir diff<ArrowUpRight className="h-3 w-3" /></button> : <p className="mt-2 text-[10px] text-slate-500">Arquivo sem alterações neste diff.</p>}</div>)}</div>;
  const relationNode = (node: BlastNode | undefined, caption: string) => node ? <div className="space-y-2"><p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">{caption}</p><button type="button" onClick={() => selectNode(node.id)} className="flex w-full items-center gap-2 rounded-xl border border-slate-200 px-3 py-2.5 text-left hover:border-indigo-400 dark:border-slate-700"><FileCode2 className="h-4 w-4 shrink-0 text-indigo-500" /><span className="min-w-0 break-all font-mono text-[11px] text-slate-700 dark:text-slate-200">{node.files.join(', ') || node.label}</span><ChevronRight className="ml-auto h-3.5 w-3.5 shrink-0 text-slate-400" /></button></div> : null;

  return (
    <section className="flex h-[calc(100dvh-8rem)] min-h-[560px] flex-col overflow-hidden border-t border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950" aria-label="Blast Radius">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <div className="flex min-w-0 items-center gap-3"><div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-400"><GitBranch className="h-5 w-5" /></div><div className="min-w-0"><h2 className="truncate text-sm font-semibold text-slate-900 dark:text-white">Blast Radius <span className="mx-1.5 font-normal text-slate-300 dark:text-slate-700">/</span><span className="font-normal text-slate-500 dark:text-slate-400">{analysis.repoName}</span></h2><p className="mt-0.5 text-[11px] text-slate-500">Explore os arquivos e acompanhe suas dependências.</p></div></div>
        <div className="flex flex-wrap items-center gap-2">
          {(hiddenCount > 0 || showAllNodes) && (
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Exibindo {visibleNodes.length}/{nodes.length} arquivos
              </span>
              <button
                type="button"
                className={smallButton}
                onClick={() => setShowAllNodes((prev) => !prev)}
              >
                {showAllNodes ? (
                  <>
                    <EyeOff className="h-3.5 w-3.5" />
                    Mostrar principais
                  </>
                ) : (
                  <>
                    <Eye className="h-3.5 w-3.5" />
                    Mostrar todos ({nodes.length})
                  </>
                )}
              </button>
            </div>
          )}
          {(selectedFindingId || selectedNodeId || selectedEdgeId) && <button type="button" className={smallButton} onClick={clearSelection}><X className="h-3.5 w-3.5" />Limpar seleção</button>}
          <button type="button" className={smallButton} aria-expanded={sidebarOpen} aria-controls="blast-inspector" onClick={() => setSidebarOpen((open) => !open)}>{sidebarOpen ? <PanelLeftClose className="h-3.5 w-3.5" /> : <PanelLeftOpen className="h-3.5 w-3.5" />}Painel</button>
        </div>
      </div>
      {activeFinding && <div className="flex items-center justify-between gap-2 border-b border-rose-200 bg-rose-50 px-4 py-2 dark:border-rose-500/20 dark:bg-rose-500/10"><span className="flex min-w-0 items-center gap-2 text-[11px] text-rose-700 dark:text-rose-300"><ShieldAlert className="h-3.5 w-3.5 shrink-0" /><span className="truncate"><strong>{activeFinding.id}</strong> · {activeFinding.title}</span></span><button type="button" onClick={() => onSelectFindingId(null)} aria-label="Limpar caminho destacado" className="rounded p-1 text-rose-500 hover:bg-rose-500/10"><X className="h-3.5 w-3.5" /></button></div>}
      <div className="relative flex min-h-0 flex-1">
        {sidebarOpen && <aside id="blast-inspector" className="absolute inset-y-0 left-0 z-20 flex w-72 shrink-0 flex-col border-r border-slate-200 bg-white shadow-xl md:static md:shadow-none dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center gap-1 border-b border-slate-200 p-2 dark:border-slate-800" role="tablist" aria-label="Painel do Blast Radius">{(['findings', 'details'] as const).map((value) => <button key={value} type="button" role="tab" id={`blast-tab-${value}`} aria-controls={`blast-panel-${value}`} aria-selected={tab === value} className={`${tabClass} ${tab === value ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300' : 'text-slate-500 hover:bg-slate-50 dark:hover:bg-slate-800'}`} onClick={() => setTab(value)}>{value === 'findings' ? <><ShieldAlert className="h-3.5 w-3.5" />Alertas<span className="rounded bg-slate-100 px-1.5 py-0.5 text-[9px] text-slate-500 dark:bg-slate-800">{analysis.findings.length}</span></> : <><Layers className="h-3.5 w-3.5" />Inspeção</>}</button>)}<button type="button" className="p-1 text-slate-400 md:hidden" aria-label="Fechar painel" onClick={() => setSidebarOpen(false)}><X className="h-4 w-4" /></button></div>
          <div className="border-b border-slate-200 p-2.5 dark:border-slate-800">
            <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950">
              <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <input
                value={nodeSearch}
                onChange={(event) => setNodeSearch(event.target.value)}
                aria-label="Buscar todos os arquivos impactados"
                placeholder={`Buscar nos ${nodes.length} arquivos impactados…`}
                className="min-w-0 flex-1 bg-transparent text-[11px] text-slate-800 outline-none placeholder:text-slate-400 dark:text-slate-200"
              />
              {nodeSearch && (
                <button
                  type="button"
                  aria-label="Limpar busca de arquivos"
                  onClick={() => setNodeSearch('')}
                  className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            {normalizedSearch && (
              <div className="mt-2 max-h-44 space-y-1 overflow-y-auto">
                {searchedNodes.length > 0 ? (
                  searchedNodes.map((node) => {
                    const isHidden = !visibleNodeIdSet.has(node.id);
                    return (
                      <button
                        key={node.id}
                        type="button"
                        onClick={() => handleSelectSearchNode(node)}
                        className="flex w-full items-center gap-2 rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 text-left hover:border-indigo-400 dark:border-slate-800 dark:bg-slate-950/60"
                      >
                        <FileCode2 className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
                        <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-slate-700 dark:text-slate-200">
                          {node.files[0] || node.label}
                        </span>
                        {isHidden && (
                          <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-medium text-amber-700 dark:text-amber-300">
                            oculto
                          </span>
                        )}
                      </button>
                    );
                  })
                ) : (
                  <p className="px-1 py-1 text-[10px] text-slate-400">
                    Nenhum arquivo correspondente encontrado.
                  </p>
                )}
              </div>
            )}
          </div>
          <div role="tabpanel" id={`blast-panel-${tab}`} aria-labelledby={`blast-tab-${tab}`} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
            {tab === 'findings' ? analysis.findings.length ? <><p className="px-1 text-[11px] leading-relaxed text-slate-500">Selecione um alerta para destacar os arquivos do caminho de exploração.</p>{analysis.findings.map((finding) => {
              const selected = selectedFindingId === finding.id;
              const critical = finding.severity === 'critical' || finding.severity === 'high';
              return <div key={finding.id} className={`overflow-hidden rounded-xl border transition ${selected ? 'border-rose-400 bg-rose-50 dark:border-rose-500/50 dark:bg-rose-500/10' : 'border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950/40 dark:hover:border-slate-600'}`}><button type="button" aria-pressed={selected} onClick={() => onSelectFindingId(selected ? null : finding.id)} className="w-full space-y-2 p-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500"><div className="flex items-center gap-2">{critical ? <ShieldAlert className="h-3.5 w-3.5 text-rose-500" /> : <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />}<span className={`font-mono text-[10px] font-semibold ${critical ? 'text-rose-600 dark:text-rose-400' : 'text-amber-700 dark:text-amber-400'}`}>{finding.id}</span><span className="ml-auto text-[9px] uppercase tracking-wide text-slate-400">{{ critical: 'Crítico', high: 'Alto', medium: 'Médio', low: 'Baixo' }[finding.severity]}</span></div><p className="text-xs font-semibold leading-relaxed text-slate-800 dark:text-slate-100">{finding.title}</p><p className="line-clamp-3 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">{finding.explanation}</p></button><div className="flex items-center justify-between gap-2 border-t border-slate-200/60 px-3 py-2 dark:border-slate-800"><span title={finding.filePath} className="truncate font-mono text-[9px] text-slate-500">{finding.filePath}:{finding.lineNumber}</span>{changedFiles.has(finding.filePath) && <button type="button" onClick={() => onJumpToFile(finding.filePath, finding.lineNumber)} className="shrink-0 rounded p-1 text-indigo-500 hover:bg-indigo-500/10" aria-label={`Abrir ${finding.filePath} na linha ${finding.lineNumber}`}><ArrowUpRight className="h-3.5 w-3.5" /></button>}</div></div>;
            })}</> : <div className="px-3 py-8 text-center"><ShieldAlert className="mx-auto mb-3 h-8 w-8 text-emerald-500" /><p className="text-xs font-medium">Nenhum alerta nesta análise</p><p className="mt-2 text-[11px] leading-relaxed text-slate-500">O mapa continua disponível para explorar as dependências dos arquivos.</p></div> : selectedEdge && source && target ? <div className="space-y-4"><div><p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-indigo-500">Relação selecionada</p><h3 className="text-sm font-semibold">Origem → Destino</h3><p className="mt-1 text-[11px] leading-relaxed text-slate-500">A seta aponta do arquivo que utiliza a dependência para o arquivo utilizado.</p></div>{relationNode(source, 'Origem · utiliza a dependência')}<div className="flex items-center gap-2 rounded-xl bg-indigo-50 p-3 dark:bg-indigo-500/10"><ArrowRight className="h-4 w-4 shrink-0 text-indigo-500" /><p className="break-words font-mono text-[11px] leading-relaxed text-indigo-700 dark:text-indigo-300">{selectedEdge.label}</p></div>{relationNode(target, 'Destino · dependência utilizada')}</div> : selectedNode ? <div className="space-y-4"><div><p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-indigo-500">Arquivo selecionado</p><h3 className="break-all text-sm font-semibold">{selectedNode.files[0]?.split('/').pop() || selectedNode.label}</h3><div className="mt-2 flex gap-2 text-[10px] text-slate-500"><span>{incoming.length} entradas</span><span>·</span><span>{outgoing.length} saídas</span></div>{hiddenNeighbors.length > 0 && <button type="button" onClick={handleExpandHiddenNeighbors} className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-indigo-300 bg-indigo-50 px-2.5 py-1.5 text-[11px] font-medium text-indigo-700 transition hover:bg-indigo-100 dark:border-indigo-500/40 dark:bg-indigo-500/15 dark:text-indigo-300 dark:hover:bg-indigo-500/25"><PlusCircle className="h-3.5 w-3.5" />Expandir +{hiddenNeighbors.length} vizinhos ocultos</button>}</div>{fileLinks(selectedNode)}{([{ items: incoming, title: 'Utilizado por', icon: ArrowDownLeft }, { items: outgoing, title: 'Depende de', icon: ArrowUpRight }]).map(({ items, title, icon: Icon }) => <div key={title}><h4 className="mb-2 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500"><Icon className="h-3 w-3" />{title} <span className="ml-auto">{items.length}</span></h4>{items.length ? <div className="space-y-1">{items.map((edge) => { const other = nodes.find((node) => node.id === (edge.from === selectedNode.id ? edge.to : edge.from)); return <button key={edge.id} type="button" onClick={() => selectEdge(edge.id)} title={edge.label} className="flex w-full items-center gap-2 rounded-lg border border-transparent px-2 py-2 text-left hover:border-indigo-200 hover:bg-indigo-50 dark:hover:border-indigo-500/30 dark:hover:bg-indigo-500/10"><FileCode2 className="h-3.5 w-3.5 shrink-0 text-slate-400" /><span className="min-w-0"><span className="block truncate font-mono text-[10px] text-slate-700 dark:text-slate-300">{other?.files[0] || other?.label}</span><span className="mt-0.5 block truncate text-[9px] text-slate-500">{edge.label}</span></span><ChevronRight className="ml-auto h-3 w-3 shrink-0 text-slate-400" /></button>; })}</div> : <p className="text-[11px] text-slate-400">Nenhuma relação neste mapa.</p>}</div>)}{!!nodeFindings.length && <div><h4 className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">Alertas relacionados</h4>{nodeFindings.map((finding) => <button key={finding.id} type="button" onClick={() => onSelectFindingId(finding.id)} className="mb-1 flex w-full gap-2 rounded-lg bg-rose-50 p-2 text-left text-[11px] text-rose-700 dark:bg-rose-500/10 dark:text-rose-300"><ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" /><span><strong>{finding.id}</strong> · {finding.title}</span></button>)}</div>}</div> : <div className="px-3 py-8 text-center"><FileCode2 className="mx-auto mb-3 h-8 w-8 text-indigo-300 dark:text-indigo-700" /><p className="text-xs font-medium">Explore uma conexão</p><p className="mt-2 text-[11px] leading-relaxed text-slate-500">Clique em um arquivo para ver suas dependências, ou em uma aresta para conferir os arquivos de origem e destino.</p></div>}
          </div>
          <div className="space-y-2 border-t border-slate-200 p-4 text-[10px] text-slate-500 dark:border-slate-800"><div className="flex items-center gap-2"><span className="h-2 w-2 rounded-full bg-indigo-500" />Arquivo alterado</div><div className="flex items-center gap-2"><span className="h-2 w-2 rounded-full border border-dashed border-amber-500" />Impacto indireto</div><div className="flex items-center gap-2"><span className="h-2 w-2 rounded-full bg-rose-500" />Caminho de exploração</div><p className="pt-1 leading-relaxed">Origem → dependência. O impacto de uma alteração pode percorrer o sentido inverso.</p></div>
        </aside>}
        <BlastGraph key={analysis.id} nodes={visibleNodes} edges={visibleEdges} selectedNodeId={selectedNodeId} selectedEdgeId={selectedEdgeId} highlightedNodeIds={highlightedNodeIds} focusRequest={focusRequest} onSelectNode={selectNode} onSelectEdge={selectEdge} />
      </div>
    </section>
  );
}
