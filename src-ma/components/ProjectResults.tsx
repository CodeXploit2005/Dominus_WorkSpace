import React, { useState } from 'react';
import { CheckCircle2, Copy, FileCode2, FileText, FolderOpen, Globe, Palette, X } from 'lucide-react';
import { renderSafeMd } from '../labels';
import type { MaRunState } from '../types';

const greeting = /^(?:xin chào|chào|hello|hi|hey|chao)(?: (?:bạn|pi|ban))?[!.,?\s]*$/i;

export function ProjectResults({ id, run }: { id: string; run: MaRunState }) {
  const [source, setSource] = useState<{name: string; text: string} | null>(null);
  const [expanded, setExpanded] = useState(false);
  const files = [...(run.files || [])].sort((a,b) => a.localeCompare(b, 'vi'));
  const folder = run.folder || '';
  const home = files.find(f => /(^|[\\/])index\.html?$/i.test(f)) || files.find(f => /\.html?$/i.test(f));
  const done = run.status === 'finished';
  const answer = run.finalSummary || (done && greeting.test(run.goal?.trim() || '') ? 'Chào bạn!' : '');
  const act = async (action: string, file = '') => {
    try {
      if (action === 'copy') {
        await navigator.clipboard.writeText(folder);
        window.FP.toast('Đã sao chép đường dẫn');
        return;
      }
      const res = await window.freePi.maResult(id, action, file);
      if (!res.ok) throw new Error(res.error);
      if (typeof res.text === 'string') setSource({ name: file, text: res.text });
    } catch (err) { window.FP.toast(String(err)); }
  };
  const answerView = done && answer ? (
    <div className="ma-md-prose text-[15px] leading-relaxed text-zinc-100" dangerouslySetInnerHTML={{__html: renderSafeMd(answer)}} />
  ) : null;

  if (!files.length) return answerView;
  const previous = run.filesChanged === false;
  const card = <section className="pi-results">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong className="text-[15px] text-zinc-100">Kết quả dự án</strong>
      {done && !previous && <span className="pi-success"><CheckCircle2 size={14}/> Hoàn thành dự án</span>}
    </div>
    <div className="flex gap-3 items-center mt-4 flex-wrap">
      <span className="pi-folder"><FolderOpen size={21}/></span>
      <div className="flex-1 min-w-[100px]">
        <strong className="text-[13px] block truncate">{folder.split(/[\\/]/).pop()}</strong>
        <div className="text-zinc-400 text-[11.5px] break-all mt-1">{folder}</div>
      </div>
      <button onClick={() => act('folder')}>Mở thư mục</button>
    </div>
    <div className="mt-3 ma-scroll max-h-[270px] overflow-auto">
      {files.slice(0, expanded ? files.length : 5).map(file => {
        const Icon = /\.css$/i.test(file) ? Palette : /\.(html?|js|tsx?)$/i.test(file) ? FileCode2 : FileText;
        return <div key={file} className="pi-entry">
          <Icon className={Icon === Palette ? 'text-violet-400' : 'text-sky-400'} size={16}/>
          <span className="truncate flex-1 font-mono" title={file}>{file}</span>
          <button onClick={() => act('read', file)}>Xem file</button>
        </div>;
      })}
    </div>
    {files.length > 5 && <button onClick={() => setExpanded(!expanded)}>{expanded ? 'Thu gọn' : 'Xem thêm ' + (files.length - 5) + ' tệp'}</button>}
    {source && <div className="mt-2">
      <div className="flex items-center justify-between gap-2">
        <strong className="truncate">{source.name}</strong>
        <button aria-label="Đóng nội dung" onClick={() => setSource(null)}><X size={14}/></button>
      </div>
      <pre className="ma-scroll max-h-[320px] overflow-auto bg-ma-s2 p-3 rounded-lg select-text">{source.text}</pre>
    </div>}
    <div className="flex flex-wrap gap-2 mt-3">
      {home && <button className="pi-preview" onClick={() => act('preview', home)}><Globe size={15}/>Xem trước website</button>}
      <button onClick={() => act('copy')}><Copy size={14}/>Sao chép đường dẫn</button>
    </div>
    {answer && done && !previous && <details className="mt-3"><summary className="cursor-pointer text-zinc-400">Kết luận</summary>
      <div className="ma-md-prose" dangerouslySetInnerHTML={{__html:renderSafeMd(answer)}}/></details>}
  </section>;
  return previous ? <>{answerView}<details className="mt-3"><summary className="cursor-pointer text-[12px] text-zinc-400 mb-2">Tệp trong phiên · {files.length}</summary>{card}</details></> : card;
}
