// Thẻ kết quả của một lượt Workspace. Chỉ tải mã khi người dùng mở tệp.
(function(FP) {
  const esc = FP.esc;
  const totals = f => f.exact
    ? `<span class="wc-count"><b>+${f.plus}</b> <i>−${f.minus}</i></span>`
    : '<span class="wc-count">—</span>';
  const icon = '<svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="3" y="2" width="18" height="20" rx="4"/><path d="M9 9h6m-3-3v6m-3 5h6"/></svg>';
  FP.changeCard = card => {
    const files = card.files;
    const total = files.reduce((r,f)=>({plus:r.plus+f.plus,minus:r.minus+f.minus,exact:r.exact && f.exact}),{plus:0,minus:0,exact:true});
    const disabled = card.expired ? 'disabled' : '';
    const rows = files.map((f,i)=>{
      const pos = f.name.lastIndexOf('/')+1;
      return `<button class="wc-file" data-action="view" data-index="${i}" ${disabled}><span><small>${esc(f.name.slice(0,pos))}</small>${esc(f.name.slice(pos))}</span>${f.created?'<em>Mới</em>':''}${totals(f)}</button>`;
    });
    return `<section class="wc-card" data-batch="${card.id}">
      <header><span class="wc-icon">${icon}</span><div><strong>${card.undone?'Đã hoàn tác':'Đã chỉnh sửa'} ${files.length} tệp</strong>${totals(total)}</div>
      <div class="wc-tools">${card.expired ? 'Đã hết hạn' : `${card.canUndo && !card.undone ? '<button data-action="undo">↶ Hoàn tác</button>':''}<button data-action="view">Xem thay đổi</button>`}</div></header>
      ${rows.slice(0,3).join('')}
      ${rows.length>3?`<details><summary><span>Hiện thêm ${rows.length-3} tệp</span><span>Thu gọn</span></summary>${rows.slice(3).join('')}</details>`:''}
      ${!card.undone && (card.inspected?.length || card.validation?.checked.length || card.validation?.assets?.length || card.validation?.issues.length) ? `<details class="wc-checks"><summary><span>Kiểm tra dự án${card.inspected?.length ? ' · '+card.inspected.length+' trích đoạn':''}${card.validation?.checked.length ? ' · '+card.validation.checked.length+' tệp đúng cú pháp':''}${card.validation?.assets?.length ? ' · '+card.validation.assets.length+' tệp liên kết':''}${card.validation?.issues.length ? ' · Còn lỗi':''}</span><span>Thu gọn kiểm tra</span></summary>
      ${card.inspected.map(n=>'<div>Đã xem · '+esc(n)+'</div>').join('')}
      ${(card.validation?.checked || []).map(n=>'<div>✓ Cú pháp · '+esc(n)+'</div>').join('')}
      ${(card.validation?.assets || []).map(n=>'<div>✓ Tệp liên kết · '+esc(n)+'</div>').join('')}
      ${(card.validation?.issues || []).map(n=>'<div>⚠ '+esc(n)+'</div>').join('')}</details>` : ''}
      ${!card.canUndo?'<footer>Có tệp không thể đối chiếu an toàn. Đã khóa hoàn tác cả lượt.</footer>':''}
      ${card.validation?.screens?.length && !card.undone ? '<footer>✓ Đã kiểm tra trang · '+esc(card.validation.screens.join(' / '))+' px</footer>':''}
      ${card.build && !card.undone ? '<footer>'+esc(card.build.ok?'✓ Build thành công'+(card.build.screens.length?' · '+card.build.screens.join(' / ')+' px':''):'Chưa hoàn tất · '+card.build.phase)+'</footer>':''}
      ${(card.home || card.build?.ok) && !card.undone && !card.expired?`<footer><button data-action="preview" data-index="-1">▷ Xem trước website</button></footer>`:''}
    </section>`;
  };

  function renderDiff(parts) {
    let left=1,right=1,lines=0;
    const output=[];
    for (const part of parts) {
      const values=part.value.split('\n');
      if (values.at(-1)==='') values.pop();
      const kind=part.added?'plus':part.removed?'minus':'same';
      for (let i=0;i<values.length;i++) {
        if (kind==='same' && i===3 && values.length>9) {
          const skip=values.length-6;
          left+=skip; right+=skip; i+=skip;
          output.push(`<div class="wc-gap">⋯ ${skip} dòng không đổi</div>`);
        }
        if (++lines>5000) return output.join('')+'<div class="wc-gap">Đã rút gọn. Chọn Mã nguồn để đọc tiếp.</div>';
        output.push(`<div class="${kind}"><i>${part.added?'':left++}</i><i>${part.removed?'':right++}</i><b>${part.added?'+':part.removed?'−':' '}</b>${esc(values[i])}</div>`);
      }
    }
    return output.join('') || 'Tệp trống';
  }

  function view(card,index,request) {
    const dlg=document.createElement('dialog');
    dlg.className='wc-dialog';
    dlg.innerHTML=`<header><strong>Thay đổi trong lượt</strong><button data-code>Mã nguồn</button><button data-preview>▷ Xem trước</button><button data-close aria-label="Đóng">✕</button></header>
      <div class="wc-body"><nav>${card.files.map((f,i)=>`<button data-file="${i}"><span>${esc(f.name)}</span>${totals(f)}</button>`).join('')}</nav><div class="wc-code"><div class="wc-path"></div><pre></pre></div></div>`;
    document.body.append(dlg);
    const el=s=>dlg.querySelector(s);
    const pre=el('pre'), code=el('[data-code]'), preview=el('[data-preview]');
    let selected, source=false, data;
    const paint=()=>{
      code.textContent=source?'So sánh':'Mã nguồn';
      if (source) pre.textContent=data.source;
      else if(data.parts) pre.innerHTML=renderDiff(data.parts);
      else pre.textContent='Thay đổi lớn. Bản trước khi sửa\n\n'+(data.before || '');
      pre.scrollTop=pre.scrollLeft=0;
    };
    async function select(i) {
      selected=i;
      const f=card.files[i];
      dlg.querySelectorAll('[data-file]').forEach(b=>b.classList.toggle('picked',Number(b.dataset.file)===i));
      el('.wc-path').textContent=f.name;
      preview.hidden=card.undone || !/\.html?$/i.test(f.name);
      code.disabled=true;
      pre.textContent='Đang tải…';
      const result=await request('detail',i);
      if (selected!==i) return;
      if (!result.ok) {pre.textContent=result.error;return;}
      data=result; code.disabled=false; paint();
    }
    el('nav').onclick=e=>{const b=e.target.closest('[data-file]');if(b) select(Number(b.dataset.file));};
    preview.onclick=async()=>{const r=await request('preview',selected);if(!r.ok) el('.wc-path').textContent=r.error;};
    code.onclick=()=>{source=!source;paint();};
    el('[data-close]').onclick=()=>dlg.close();
    dlg.onclose=()=>dlg.remove();
    dlg.showModal();
    select(index);
  }

  document.getElementById('chat').addEventListener('click',async e=>{
    const btn=e.target.closest('.wc-card button[data-action]');
    if (!btn) return;
    const id=FP.S.activeId, batch=btn.closest('.wc-card').dataset.batch;
    const card=FP.activeView().messages.find(m=>m.role==='changes' && m.id===batch);
    if (!card) return;
    const request=(action,index)=>window.freePi.workspaceChanges(id,batch,action,index);
    const action=btn.dataset.action,index=Number(btn.dataset.index || 0);
    if (action==='view') return view(card,index,request);
    btn.disabled=true;
    try {
      const result=await request(action,index);
      if (!result.ok) FP.toast(result.error,6000);
      else if(action==='undo' && !result.cancelled) FP.toast('Đã hoàn tác thay đổi của lượt này.');
    } finally {btn.disabled=false;}
  });
})(window.FP);
