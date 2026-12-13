(function(){
  "use strict";

  // Decided once, at load: is this device's primary pointer touch (phone/tablet) or a
  // precise pointer (mouse/trackpad/pen)? Every interaction branches on this single flag
  // rather than per-event checks, so desktop and touch never share a code path.
  var IS_TOUCH_PRIMARY = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);

  var STORAGE_KEY = 'adesc_state_v5';
  var VIEW_KEY = 'adesc_view_v2';
  var THEME_KEY = 'adesc_theme';

  var PALETTE = [
    { bg:'#D5F0EA', border:'#0E7C6B' },
    { bg:'#FBE7C6', border:'#A66A06' },
    { bg:'#E1E4FA', border:'#4650B0' },
    { bg:'#FAD9E2', border:'#B93B62' },
    { bg:'#DCEED0', border:'#3F7A34' },
    { bg:'#EAE0F7', border:'#7548AE' },
    { bg:'#D6EBFB', border:'#1A72A6' },
    { bg:'#F3E4D0', border:'#93602F' }
  ];

  var MIN_UNIT_W = 220, MIN_UNIT_H = 60;
  var DEFAULT_UNIT_W = 340, DEFAULT_UNIT_H = 190;

  function defaultState(){
    return { nextId:1, main:{ name:'PPrinc', x:60, y:40, calls:[], functions:[] }, units:[] };
  }

  var state = loadState() || defaultState();
  var funcForm = null;
  var collapsedSidebarSections = new Set(); // unit ids + '__main__': collapsed in the sidebar (session only)
  var pendingLayout = false;
  var downloadsCapPromise = null;
  var view = loadView() || { x:80, y:60, scale:1, arrowWidth:2, textScale:1, mode:'edit', sidebarWidth:380 };
  if(typeof view.arrowWidth !== 'number') view.arrowWidth = 2;
  if(typeof view.textScale !== 'number') view.textScale = 1;
  if(view.mode !== 'edit' && view.mode !== 'view') view.mode = 'edit';
  if(typeof view.sidebarWidth !== 'number') view.sidebarWidth = 380;
  if(typeof view.showArrows !== 'boolean') view.showArrows = true;
  if(typeof view.colorArrows !== 'boolean') view.colorArrows = true;
  if(!Array.isArray(view.hiddenUnits)) view.hiddenUnits = []; // unit ids (or '__main__') hidden from the canvas
  function isContainerShown(id){ return view.hiddenUnits.indexOf(id) === -1; }
  var focusId = null;   // id of the function/main currently isolated in view mode, or null
  var focusSet = null;  // Set of ids visible while focused (the function itself + callers + callees)
  var armedElId = null; // touch only: an element must be tapped once to "arm" it before it can be dragged

  function setArmed(key, el){
    armedElId = key;
    document.querySelectorAll('.touch-armed').forEach(function(n){ n.classList.remove('touch-armed'); });
    if(el) el.classList.add('touch-armed');
  }
  function deselectTouchArmed(){
    if(armedElId === null) return;
    armedElId = null;
    document.querySelectorAll('.touch-armed').forEach(function(n){ n.classList.remove('touch-armed'); });
  }
  function reapplyArmedHighlight(){
    if(armedElId === null) return;
    var world = document.getElementById('canvas-world');
    if(!world) return;
    var el = (armedElId === '__main__')
      ? world.querySelector('.main-box')
      : (world.querySelector('.unit-diagram[data-uid="'+cssEscape(armedElId)+'"]') || world.querySelector('.func-node[data-fnode="'+cssEscape(armedElId)+'"]'));
    if(el) el.classList.add('touch-armed');
  }

  function uid(prefix){ return prefix + (state.nextId++); }
  function esc(s){
    return String(s == null ? '' : s)
      .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }
  function cssEscape(str){
    if(window.CSS && CSS.escape) return CSS.escape(str);
    return String(str).replace(/([^a-zA-Z0-9_-])/g, '\\$1');
  }
  function debounce(fn, ms){
    var t;
    return function(){
      var args = arguments, ctx = this;
      clearTimeout(t);
      t = setTimeout(function(){ fn.apply(ctx, args); }, ms);
    };
  }

  // ---- Persistence ----
  function migrateFunc(f, fi){
    if(typeof f.x !== 'number') f.x = 24;
    if(typeof f.y !== 'number') f.y = 24 + fi * 100;
    if(Array.isArray(f.inputs)) f.inputs = f.inputs.map(function(p){ return p.name ? (p.name+' : '+p.type) : p.type; }).join('\n');
    if(Array.isArray(f.outputs)) f.outputs = f.outputs.map(function(p){ return p.name ? (p.name+' : '+p.type) : p.type; }).join('\n');
    if(f.inputs == null) f.inputs = '';
    if(f.outputs == null) f.outputs = '';
    if(!Array.isArray(f.calls)) f.calls = [];
    if(typeof f.hidden !== 'boolean') f.hidden = false;
    if(typeof f.notes !== 'string') f.notes = '';
  }
  function migrate(s){
    if(!s || !Array.isArray(s.units)) return null;
    if(typeof s.nextId !== 'number') s.nextId = 1;
    if(!s.main || typeof s.main !== 'object'){
      s.main = {
        name: (typeof s.mainName === 'string') ? s.mainName : 'PPrinc',
        x: (typeof s.mainX === 'number') ? s.mainX : 60,
        y: (typeof s.mainY === 'number') ? s.mainY : 40,
        calls: Array.isArray(s.mainCalls) ? s.mainCalls : [],
        functions: []
      };
    }
    if(typeof s.main.name !== 'string') s.main.name = 'PPrinc';
    if(typeof s.main.x !== 'number') s.main.x = 60;
    if(typeof s.main.y !== 'number') s.main.y = 40;
    delete s.mainName; delete s.mainCalls; delete s.mainX; delete s.mainY;
    if(!Array.isArray(s.main.functions)) s.main.functions = [];
    if(!Array.isArray(s.main.calls)) s.main.calls = [];
    s.main.functions = s.main.functions.filter(function(f){ return f && typeof f==='object' && typeof f.id==='string' && f.id; });
    s.main.functions.forEach(migrateFunc);
    s.units.forEach(function(u, ui){
      if(!u || typeof u !== 'object') u = {};
      if(typeof u.x !== 'number') u.x = 40 + (ui % 3) * 440;
      if(typeof u.y !== 'number') u.y = 140 + Math.floor(ui / 3) * 380;
      if(!u.color || typeof u.color.bg !== 'string' || typeof u.color.border !== 'string') u.color = PALETTE[ui % PALETTE.length];
      if(!Array.isArray(u.functions)) u.functions = [];
      if(typeof u.name !== 'string') u.name = 'Unité';
      if(typeof u.role !== 'string') u.role = '';
      if(typeof u.tads !== 'string') u.tads = '';
      u.functions = u.functions.filter(function(f){ return f && typeof f==='object' && typeof f.id==='string' && f.id; });
      u.functions.forEach(migrateFunc);
      s.units[ui] = u;
    });
    return s;
  }
  function loadState(){
    try{
      var raw = localStorage.getItem(STORAGE_KEY);
      if(!raw) return null;
      return migrate(JSON.parse(raw));
    }catch(e){ return null; }
  }
  function saveState(){
    try{ localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }catch(e){}
  }
  function loadView(){
    try{
      var raw = localStorage.getItem(VIEW_KEY);
      if(!raw) return null;
      var v = JSON.parse(raw);
      if(typeof v.x==='number' && typeof v.y==='number' && typeof v.scale==='number') return v;
      return null;
    }catch(e){ return null; }
  }
  var saveViewDebounced = debounce(function(){
    try{ localStorage.setItem(VIEW_KEY, JSON.stringify(view)); }catch(e){}
  }, 200);

  // ---- Model helpers ----
  function getUnit(id){
    for(var i=0;i<state.units.length;i++){ if(state.units[i].id===id) return state.units[i]; }
    return null;
  }
  function getContainer(containerId){ return containerId === '__main__' ? state.main : getUnit(containerId); }
  function allContainers(){ return [state.main].concat(state.units); }
  function computeAnchorDegrees(){
    var out = {}, incoming = {};
    function bump(map, id){ map[id] = (map[id]||0) + 1; }
    state.main.calls.forEach(function(fid){ bump(out, '__main__'); bump(incoming, fid); });
    allContainers().forEach(function(c){
      c.functions.forEach(function(f){
        f.calls.forEach(function(cid){ bump(out, f.id); bump(incoming, cid); });
      });
    });
    return { out: out, incoming: incoming };
  }
  // How wide a box needs to be so every arrow anchored to it (per nextOffset's spacing
  // formula below) still lands within its own edge, instead of spilling out past a narrow
  // box where anchors would bunch together or overshoot into a neighboring element.
  function anchorMinWidth(degree){
    if(degree <= 1) return 0;
    var spacing = Math.max(18, view.arrowWidth * 5);
    return (degree - 1) * spacing + 50;
  }
  function findFunc(id){
    for(var j=0;j<state.main.functions.length;j++){
      if(state.main.functions[j].id===id) return { func:state.main.functions[j], containerId:'__main__' };
    }
    for(var i=0;i<state.units.length;i++){
      var u = state.units[i];
      for(var k=0;k<u.functions.length;k++){
        if(u.functions[k].id===id) return { func:u.functions[k], containerId:u.id };
      }
    }
    return null;
  }
  function cleanupCalls(idSet){
    state.main.calls = state.main.calls.filter(function(id){ return !idSet.has(id); });
    allContainers().forEach(function(c){
      c.functions.forEach(function(f){ f.calls = f.calls.filter(function(id){ return !idSet.has(id); }); });
    });
  }
  function defaultPositionForNew(containerId, fi){
    if(containerId === '__main__') return { x: state.main.x + 220, y: state.main.y + fi * 90 };
    return { x:16, y:16 + fi*70 };
  }

  // ---- Mutations ----
  function addUnit(){
    var idx = state.units.length;
    state.units.push({
      id: uid('u'), name:'Nouvelle unité', role:'',
      color: PALETTE[idx % PALETTE.length],
      x: 40 + (idx % 3) * 440, y: 140 + Math.floor(idx / 3) * 380,
      tads:'', functions:[]
    });
    saveState(); render();
  }
  function deleteUnit(unitId){
    var u = getUnit(unitId);
    if(!u) return;
    var ids = new Set(u.functions.map(function(f){ return f.id; }));
    state.units = state.units.filter(function(x){ return x.id!==unitId; });
    cleanupCalls(ids);
    if(funcForm && funcForm.containerId===unitId) funcForm = null;
    saveState(); render();
  }
  function setUnitColor(unitId, color){
    var u = getUnit(unitId);
    if(!u) return;
    u.color = color;
    saveState(); render();
  }
  function deleteFunction(funcId){
    var res = findFunc(funcId);
    if(!res) return;
    var container = getContainer(res.containerId);
    container.functions = container.functions.filter(function(f){ return f.id!==funcId; });
    cleanupCalls(new Set([funcId]));
    if(funcForm && funcForm.editingId===funcId) funcForm = null;
    saveState(); render();
  }
  function reorderFunc(containerId, fromIndex, toIndex){
    var container = getContainer(containerId);
    if(!container) return;
    var arr = container.functions;
    if(fromIndex<0 || fromIndex>=arr.length || toIndex<0 || toIndex>=arr.length || fromIndex===toIndex) return;
    var item = arr.splice(fromIndex, 1)[0];
    arr.splice(toIndex, 0, item);
    saveState(); renderSidebar();
  }
  function openAddFuncForm(containerId){
    funcForm = { containerId:containerId, editingId:null, name:'', inputs:'', outputs:'', notes:'', calls:new Set() };
    renderSidebar();
  }
  function openEditFuncForm(funcId){
    var res = findFunc(funcId);
    if(!res) return;
    funcForm = {
      containerId: res.containerId, editingId: funcId, name: res.func.name,
      inputs: res.func.inputs || '', outputs: res.func.outputs || '', notes: res.func.notes || '',
      calls: new Set(res.func.calls)
    };
    renderSidebar();
  }
  function closeFuncForm(){ funcForm = null; renderSidebar(); }
  function saveFuncForm(){
    if(!funcForm) return;
    var name = (funcForm.name || '').trim();
    if(!name){ alert('Le nom de la fonction/procédure est requis.'); return; }
    var inputs = (funcForm.inputs || '').trim();
    var outputs = (funcForm.outputs || '').trim();
    var notes = (funcForm.notes || '').trim();
    var calls = Array.from(funcForm.calls);

    if(funcForm.editingId){
      var res = findFunc(funcForm.editingId);
      if(res){ res.func.name = name; res.func.inputs = inputs; res.func.outputs = outputs; res.func.notes = notes; res.func.calls = calls; }
    } else {
      var container = getContainer(funcForm.containerId);
      if(container){
        var fi = container.functions.length;
        var pos = defaultPositionForNew(funcForm.containerId, fi);
        container.functions.push({ id: uid('f'), name:name, inputs:inputs, outputs:outputs, notes:notes, calls:calls, x:pos.x, y:pos.y });
      }
    }
    funcForm = null;
    saveState(); render();
  }
  function resetAll(){
    state = defaultState();
    funcForm = null;
    view.hiddenUnits = []; saveViewDebounced();
    collapsedSidebarSections.clear();
    saveState(); render();
  }

  // ---- Sidebar rendering ----
  function render(){ renderSidebar(); renderCanvas(); }

  function renderGroupedCalls(selectedIds, checkAction, excludeId){
    var groups = [];
    if(state.main.functions.length>0) groups.push({ id:'__main__', label: state.main.name || 'Programme principal', functions: state.main.functions });
    state.units.forEach(function(u){ if(u.functions.length>0) groups.push({ id:u.id, label:u.name || 'Unité', functions:u.functions }); });

    var rendered = groups.map(function(g){
      var items = g.functions.filter(function(f){ return f.id !== excludeId; });
      if(items.length===0) return '';
      var checkedCount = items.filter(function(f){ return selectedIds.indexOf(f.id)!==-1; }).length;
      var inner = items.map(function(f){
        var checked = selectedIds.indexOf(f.id)!==-1 ? 'checked' : '';
        return '<label class="call-item"><input type="checkbox" data-action="'+checkAction+'" data-fid="'+f.id+'" '+checked+'/><span>'+esc(f.name)+'</span></label>';
      }).join('');
      return '<details class="calls-group"><summary>'+esc(g.label)+' <span class="calls-count">'+checkedCount+'/'+items.length+'</span></summary><div class="calls-list">'+inner+'</div></details>';
    }).join('');

    return rendered || '<p class="hint small">Aucune fonction définie pour le moment.</p>';
  }

  function renderFuncSection(containerId, containerFunctions){
    var listHtml;
    if(containerFunctions.length===0){
      listHtml = '<p class="hint small">Aucune fonction.</p>';
    } else {
      var items = containerFunctions.map(function(f){
        var row = renderFuncRow(f);
        var details = renderFuncDetails(f);
        var editHtml = (funcForm && funcForm.editingId === f.id) ? renderFuncForm() : '';
        return '<div class="func-item" data-fid="'+f.id+'">'+row+details+editHtml+'</div>';
      }).join('');
      listHtml = '<div class="func-list" data-cid="'+containerId+'">' + items + '</div>';
    }
    var addHtml = (funcForm && funcForm.containerId===containerId && !funcForm.editingId) ? renderFuncForm() : '';
    return listHtml +
      '<button class="btn btn-ghost add-func-btn" data-action="add-func" data-cid="'+containerId+'">+ Fonction / procédure</button>' +
      addHtml;
  }

  function renderSidebar(){
    var sb = document.getElementById('sidebar');

    var mainCallsHtml = renderGroupedCalls(state.main.calls, 'main-call', null);
    var unitsHtml = state.units.length===0
      ? '<p class="hint">Ajoutez une unité pour commencer votre analyse.</p>'
      : state.units.map(function(u){ return renderUnitCard(u); }).join('');

    var mainCollapsed = collapsedSidebarSections.has('__main__');
    var mainChevron = mainCollapsed ? '▸' : '▾';
    var mainBodyHtml = mainCollapsed
      ? '<p class="hint small">'+state.main.functions.length+' fonction'+(state.main.functions.length!==1?'s':'')+' propre'+(state.main.functions.length!==1?'s':'')+'.</p>'
      : (
          '<label class="field"><span>Nom</span><input type="text" value="'+esc(state.main.name)+'" data-action="main-name"/></label>'+
          '<div class="calls-block"><span class="calls-label">Appelle</span>'+mainCallsHtml+'</div>'+
          '<div class="calls-block"><span class="calls-label">Procédures/fonctions propres au programme principal</span>'+
            renderFuncSection('__main__', state.main.functions)+
          '</div>'
        );

    sb.innerHTML =
      '<div class="side-section main-card">'+
        '<div class="section-head">'+
          '<h2><button class="icon-btn plain collapse-toggle" data-action="toggle-sidebar-collapse" data-uid="__main__" title="'+(mainCollapsed?'Développer':'Réduire')+'">'+mainChevron+'</button> Programme principal</h2>'+visibilityButton('__main__')+
        '</div>'+
        mainBodyHtml+
      '</div>'+
      '<div class="side-section">'+
        '<div class="section-head"><h2>Unités</h2><button class="btn btn-primary" data-action="add-unit">+ Unité</button></div>'+
        unitsHtml+
      '</div>';

    attachFuncReorderHandlers();
  }

  // ---- Drag-to-reorder functions/procedures within the sidebar (each unit's own list,
  // or the main program's own list — never across containers) ----
  function attachFuncReorderHandlers(){
    document.querySelectorAll('.func-list').forEach(function(listEl){
      var containerId = listEl.dataset.cid;
      listEl.querySelectorAll(':scope > .func-item > .func-list-row > .func-drag-handle').forEach(function(handle){
        handle.addEventListener('pointerdown', function(e){
          if(e.button !== undefined && e.button !== 0) return;
          e.preventDefault();
          var item = handle.closest('.func-item');
          if(!item) return;
          var items = Array.prototype.slice.call(listEl.querySelectorAll(':scope > .func-item'));
          var startIndex = items.indexOf(item);
          if(startIndex < 0 || items.length < 2) return;

          var rects = items.map(function(it){ return it.getBoundingClientRect(); });
          var startY = e.clientY;
          var currentIndex = startIndex;
          var moved = false;

          try{ handle.setPointerCapture(e.pointerId); }catch(err){}

          function onMove(ev){
            var dy = ev.clientY - startY;
            if(!moved && Math.abs(dy) > 3) moved = true;
            if(!moved) return;
            item.classList.add('func-item-dragging');
            item.style.transform = 'translateY(' + dy + 'px)';

            var draggedCenter = rects[startIndex].top + rects[startIndex].height/2 + dy;
            var idx = 0;
            items.forEach(function(it, i){
              if(i === startIndex) return;
              var center = rects[i].top + rects[i].height/2;
              if(center < draggedCenter) idx++;
            });
            currentIndex = Math.max(0, Math.min(items.length - 1, idx));

            items.forEach(function(it, i){
              if(i === startIndex) return;
              var shift = 0;
              if(currentIndex < startIndex && i >= currentIndex && i < startIndex) shift = rects[startIndex].height;
              else if(currentIndex > startIndex && i > startIndex && i <= currentIndex) shift = -rects[startIndex].height;
              it.style.transform = shift ? 'translateY(' + shift + 'px)' : '';
            });
          }
          function onUp(){
            try{ handle.releasePointerCapture(e.pointerId); }catch(err){}
            document.removeEventListener('pointermove', onMove);
            document.removeEventListener('pointerup', onUp);
            items.forEach(function(it){ it.style.transform = ''; });
            item.classList.remove('func-item-dragging');
            if(moved && currentIndex !== startIndex){
              reorderFunc(containerId, startIndex, currentIndex);
            }
          }
          document.addEventListener('pointermove', onMove);
          document.addEventListener('pointerup', onUp);
        });
      });
    });
  }

  function visibilityButton(id){
    var shown = isContainerShown(id);
    return '<button class="icon-btn plain unit-visibility'+(shown?'':' is-hidden')+'" data-action="toggle-unit-visible" data-uid="'+esc(id)+'" title="'+(shown?'Masquer sur le schéma':'Afficher sur le schéma')+'" aria-pressed="'+(!shown)+'">'+(shown?'👁':'⊘')+'</button>';
  }
  function renderUnitCard(u){
    var collapsed = collapsedSidebarSections.has(u.id);
    var chevron = collapsed ? '▸' : '▾';
    var swatches = PALETTE.map(function(c){
      var active = (c.border===u.color.border) ? ' active' : '';
      var idx = PALETTE.indexOf(c);
      return '<button class="swatch'+active+'" style="background:'+c.bg+';border-color:'+c.border+'" data-action="unit-color" data-uid="'+u.id+'" data-cidx="'+idx+'" title="Couleur de l’unité"></button>';
    }).join('');

    var bodyHtml = collapsed
      ? '<p class="hint small">'+u.functions.length+' fonction'+(u.functions.length!==1?'s':'')+'.</p>'
      : (
          '<textarea class="unit-role-input" rows="2" placeholder="Rôle de l’unité (note interne, non affichée sur le schéma)" data-action="unit-role" data-uid="'+u.id+'">'+esc(u.role)+'</textarea>'+
          '<div class="palette-row">'+swatches+'</div>'+
          '<details class="tad-details"><summary>TAD (types abstraits de données)</summary>'+
            '<textarea class="tad-input" rows="6" placeholder="ex. TTree = structure ... finstructure" data-action="unit-tads" data-uid="'+u.id+'">'+esc(u.tads)+'</textarea>'+
          '</details>'+
          '<p class="hint canvas-note">Le rôle et les TAD sont des notes de travail : ils n’apparaissent pas sur le schéma, seules les fonctions/procédures y figurent.</p>'+
          renderFuncSection(u.id, u.functions)
        );

    return (
      '<div class="unit-card'+(isContainerShown(u.id)?'':' unit-card-hidden')+'" style="--u-bg:'+u.color.bg+';--u-border:'+u.color.border+'">'+
        '<div class="unit-card-head">'+
          '<button class="icon-btn plain collapse-toggle" data-action="toggle-sidebar-collapse" data-uid="'+u.id+'" title="'+(collapsed?'Développer':'Réduire')+'">'+chevron+'</button>'+
          '<input class="unit-name-input" type="text" value="'+esc(u.name)+'" placeholder="Nom de l’unité" data-action="unit-name" data-uid="'+u.id+'"/>'+
          visibilityButton(u.id)+
          '<button class="icon-btn danger" data-action="delete-unit" data-uid="'+u.id+'" title="Supprimer l’unité">✕</button>'+
        '</div>'+
        bodyHtml+
      '</div>'
    );
  }

  function sigText(f){
    var ins = (f.inputs && f.inputs.trim()) ? f.inputs.trim().replace(/\n+/g, ', ') : '/';
    var outs = (f.outputs && f.outputs.trim()) ? f.outputs.trim().replace(/\n+/g, ', ') : '/';
    return ins + ' → ' + outs;
  }
  function renderFuncDetails(f){
    var insText = (f.inputs && f.inputs.trim()) ? esc(f.inputs.trim()).replace(/\n/g,'<br>') : '/';
    var outsText = (f.outputs && f.outputs.trim()) ? esc(f.outputs.trim()).replace(/\n/g,'<br>') : '/';
    var notesText = (f.notes && f.notes.trim())
      ? esc(f.notes.trim()).replace(/\n/g,'<br>')
      : '<span class="func-details-empty">Aucun commentaire.</span>';
    return (
      '<details class="func-details">'+
        '<summary>Détails (entrées, sorties, commentaire)</summary>'+
        '<div class="func-details-body">'+
          '<div class="func-details-row"><span class="func-details-label">Entrées</span><div class="func-details-value">'+insText+'</div></div>'+
          '<div class="func-details-row"><span class="func-details-label">Sorties</span><div class="func-details-value">'+outsText+'</div></div>'+
          '<div class="func-details-row"><span class="func-details-label">Commentaire</span><div class="func-details-value prose">'+notesText+'</div></div>'+
        '</div>'+
      '</details>'
    );
  }
  function renderFuncRow(f){
    var hiddenCls = f.hidden ? ' func-hidden' : '';
    var eyeIcon = f.hidden ? '⦸' : '👁';
    var eyeTitle = f.hidden ? 'Afficher dans le schéma' : 'Masquer du schéma';
    return (
      '<div class="func-list-row'+hiddenCls+'">'+
        '<span class="func-drag-handle" title="Glisser pour réordonner">⠿</span>'+
        '<div class="func-list-info">'+
          '<span class="func-name">'+esc(f.name)+'</span>'+
          '<span class="func-sig">'+esc(sigText(f))+'</span>'+
        '</div>'+
        '<div class="func-list-actions">'+
          '<button class="icon-btn" data-action="toggle-func-visible" data-fid="'+f.id+'" title="'+eyeTitle+'">'+eyeIcon+'</button>'+
          '<button class="icon-btn" data-action="edit-func" data-fid="'+f.id+'" title="Modifier">✎</button>'+
          '<button class="icon-btn danger" data-action="delete-func" data-fid="'+f.id+'" title="Supprimer">✕</button>'+
        '</div>'+
      '</div>'
    );
  }
  function renderFuncForm(){
    var isEdit = !!funcForm.editingId;
    var callsHtml = renderGroupedCalls(Array.from(funcForm.calls), 'func-call', funcForm.editingId);

    return (
      '<div class="func-form">'+
        '<label class="field"><span>Nom</span><input type="text" value="'+esc(funcForm.name)+'" placeholder="ex. essai" data-form="name"/></label>'+
        '<label class="field"><span>Entrées</span><textarea rows="2" placeholder="mot : Chaîne" data-form="inputs">'+esc(funcForm.inputs)+'</textarea></label>'+
        '<p class="hint small">Avec noms : <code>a, b : Naturel</code> (une ligne par groupe). Sans noms : un type par ligne, ex. <code>Naturel*3</code> puis, à la ligne suivante, <code>TUser</code>. Laissez vide s’il n’y en a pas.</p>'+
        '<label class="field"><span>Sorties</span><textarea rows="2" placeholder="gagné : Booléen" data-form="outputs">'+esc(funcForm.outputs)+'</textarea></label>'+
        '<p class="hint small">Même notation que les entrées.</p>'+
        '<label class="field"><span>Commentaire <span class="hint small" style="display:inline">(panneau seulement, jamais affiché sur le schéma)</span></span>'+
          '<textarea class="func-notes-input" rows="4" placeholder="Expliquez en détail ce que fait cette fonction/procédure : algorithme, cas particuliers, hypothèses…" data-form="notes">'+esc(funcForm.notes)+'</textarea>'+
        '</label>'+
        '<div class="calls-block"><span class="calls-label">Appelle</span>'+callsHtml+'</div>'+
        '<div class="form-actions">'+
          '<button class="btn btn-primary" data-action="save-func">'+(isEdit?'Enregistrer':'Ajouter')+'</button>'+
          '<button class="btn btn-ghost" data-action="cancel-func">Annuler</button>'+
        '</div>'+
      '</div>'
    );
  }

  // ---- Canvas rendering ----
  function renderFuncNode(f, degrees){
    var hasIn = f.inputs && f.inputs.trim();
    var hasOut = f.outputs && f.outputs.trim();
    var inHtml = hasIn ? ('<div class="io io-in">'+esc(f.inputs.trim()).replace(/\n/g,'<br>')+'</div><div class="arrow">→</div>') : '';
    var outHtml = hasOut ? ('<div class="arrow">→</div><div class="io io-out">'+esc(f.outputs.trim()).replace(/\n/g,'<br>')+'</div>') : '';
    var degree = Math.max((degrees.out[f.id]||0), (degrees.incoming[f.id]||0));
    var minW = anchorMinWidth(degree);
    var boxStyle = minW ? ' style="min-width:'+minW+'px"' : '';
    return '<div class="func-node" data-fnode="'+f.id+'" style="left:'+f.x+'px;top:'+f.y+'px">'+
      inHtml+'<div class="func-box" data-fid="'+f.id+'"'+boxStyle+'>'+esc(f.name)+'</div>'+outHtml+
    '</div>';
  }

  function renderCanvas(){
    var world = document.getElementById('canvas-world');
    var html = '<div class="world-origin" style="position:absolute;left:0;top:0;width:0;height:0"></div>';
    var degrees = computeAnchorDegrees();

    var mainDegree = Math.max((degrees.out['__main__']||0), (degrees.incoming['__main__']||0));
    var mainMinW = anchorMinWidth(mainDegree);
    var mainStyle = 'left:'+state.main.x+'px;top:'+state.main.y+'px'+(mainMinW ? ';min-width:'+mainMinW+'px' : '');
    html += '<div class="main-box" data-fid="__main__" style="'+mainStyle+'">'+esc(state.main.name || 'Programme')+'</div>';
    state.main.functions.forEach(function(f){ html += renderFuncNode(f, degrees); });

    state.units.forEach(function(u){
      html += '<section class="unit-diagram" data-uid="'+u.id+'" style="left:'+u.x+'px;top:'+u.y+'px;--u-bg:'+u.color.bg+';--u-border:'+u.color.border+'">';
      html += '<div class="unit-diagram-head"><h3>'+esc(u.name || 'Unité')+'</h3></div>';
      html += '<div class="unit-body" data-uid="'+u.id+'">';
      if(u.functions.length===0){
        html += '<p class="hint small unit-empty-hint">Aucune fonction.</p>';
      } else {
        u.functions.forEach(function(f){ html += renderFuncNode(f, degrees); });
      }
      html += '</div>';
      if(view.mode === 'edit'){
        html += '<div class="resize-handle" data-uid="'+u.id+'" title="Redimensionner"></div>';
      }
      html += '</section>';
    });

    world.innerHTML = html;
    applyTransform();
    attachDragHandlers();
    applyFocusVisibility();
    reapplyArmedHighlight();

    var isEmpty = state.units.length===0 && state.main.calls.length===0 && state.main.functions.length===0;
    var emptyEl = document.getElementById('empty-state');
    if(emptyEl) emptyEl.hidden = !isEmpty;

    requestAnimationFrame(layoutAndDraw);
  }

  // ---- Layout: unit boxes auto-grow (horizontally and/or vertically) to fit their
  // functions/procedures; a manual resize sets a floor, not a hard ceiling — the box
  // never shrinks below what its current content needs. ----
  function layoutUnitBox(u, world){
    var sectionEl = world.querySelector('.unit-diagram[data-uid="'+u.id+'"]');
    var bodyEl = world.querySelector('.unit-body[data-uid="'+u.id+'"]');
    if(!sectionEl || !bodyEl) return false;

    var baseW = Math.max(MIN_UNIT_W, u.w || DEFAULT_UNIT_W);
    var baseH = Math.max(MIN_UNIT_H, u.h || DEFAULT_UNIT_H);

    var nodes = bodyEl.querySelectorAll('.func-node');
    var naturalW = 0, naturalH = 0;
    nodes.forEach(function(node){
      if(node.style.display === 'none') return;
      var nw = node.offsetWidth, nh = node.offsetHeight;
      var x = parseFloat(node.style.left) || 0, y = parseFloat(node.style.top) || 0;
      naturalW = Math.max(naturalW, x + nw + 22);
      naturalH = Math.max(naturalH, y + nh + 22);
    });

    var w = Math.max(baseW, naturalW);
    var h = Math.max(baseH, naturalH);
    var grew = (w > baseW) || (h > baseH);
    if(w > baseW) u.w = w;
    if(h > baseH) u.h = h;

    bodyEl.style.width = w + 'px';
    bodyEl.style.height = h + 'px';
    sectionEl.style.width = w + 'px';

    // Safety net only: with the box sized to fit above, this should rarely need to move
    // anything — it only matters right after a manual resize shrinks below old content.
    var changed = false;
    nodes.forEach(function(node){
      if(node.style.display === 'none') return;
      var nw = node.offsetWidth, nh = node.offsetHeight;
      var maxX = Math.max(0, w - nw), maxY = Math.max(0, h - nh);
      var x = parseFloat(node.style.left) || 0, y = parseFloat(node.style.top) || 0;
      var nx = Math.min(Math.max(0, x), maxX), ny = Math.min(Math.max(0, y), maxY);
      if(nx !== x || ny !== y){
        node.style.left = nx + 'px'; node.style.top = ny + 'px';
        var res = findFunc(node.dataset.fnode);
        if(res){ res.func.x = nx; res.func.y = ny; changed = true; }
      }
    });
    return changed || grew;
  }

  function layoutAndDraw(){
    var world = document.getElementById('canvas-world');
    if(!world) return;
    var anyChanged = false;
    state.units.forEach(function(u){ if(layoutUnitBox(u, world)) anyChanged = true; });
    if(anyChanged) saveState();
    drawConnectors();
  }
  function scheduleLayout(){
    if(pendingLayout) return;
    pendingLayout = true;
    requestAnimationFrame(function(){ pendingLayout = false; layoutAndDraw(); });
  }

  // ---- Connector routing ----
  // Arrows are routed once in *world* coordinates (independent of pan/zoom) and cached:
  // panning or zooming only re-projects the cached routes, so they never jump around and
  // the (fairly expensive) routing runs only when the diagram itself changes.
  //
  // Pipeline:
  //  1. Ports — each box's outgoing arrows leave from its bottom edge and incoming ones
  //     enter its top edge, spread along the edge and ordered by where the other end is,
  //     so arrows leaving the same box don't cross right at the box.
  //  2. Routing — orthogonal A* on a sparse grid built from every box's padded edges (plus
  //     the channel midlines between them). Cost = length + a penalty per bend + a penalty
  //     per crossing + a penalty for piling into a segment other arrows already use. Boxes
  //     (with their input/output labels) are never crossed.
  //  3. Lane separation ("nudging") — arrows that share a stretch of the same corridor are
  //     spread into parallel lanes, ordered so that they don't cross where they split, and
  //     kept inside the free space between boxes.
  var routeCache = { sig:null, routes:null };
  var isInteracting = false; // true while a box/unit is dragged or resized: cheap preview routes

  function arrowColorFor(srcId){
    if(!view.colorArrows) return null;
    var res = findFunc(srcId);
    if(!res || res.containerId === '__main__') return null;
    var u = getUnit(res.containerId);
    return u && u.color ? u.color.border : null;
  }

  function collectRoutingInput(rootEl, refEl, renderScale){
    var refRect = refEl.getBoundingClientRect();
    var probe = rootEl.querySelector('.world-origin');
    var pr = probe ? probe.getBoundingClientRect() : rootEl.getBoundingClientRect();
    var ox = pr.left - refRect.left, oy = pr.top - refRect.top;
    // World coordinates come from the layout itself (offset chains, relative to the probe at
    // the world origin), not from on-screen rects, so they are identical at every zoom level
    // and the cached routes stay valid while panning/zooming.
    function absOffset(el){
      var l = 0, t = 0, cur = el;
      while(cur){
        l += cur.offsetLeft; t += cur.offsetTop;
        var par = cur.offsetParent;
        if(par){ l += par.clientLeft; t += par.clientTop; }
        cur = par;
      }
      return { l:l, t:t };
    }
    var origin = probe ? absOffset(probe) : absOffset(rootEl);
    function worldRect(el){
      var a = absOffset(el), l = a.l - origin.l, t = a.t - origin.t;
      return { l:l, t:t, r:l + el.offsetWidth, b:t + el.offsetHeight };
    }
    var nodes = {};
    rootEl.querySelectorAll('[data-fid]').forEach(function(el){
      if(el.style.display === 'none') return;
      var wrapper = el.closest('.func-node');
      if(wrapper && wrapper.style.display === 'none') return;
      var section = el.closest('.unit-diagram');
      if(section && section.style.display === 'none') return;
      if(el.offsetParent === null) return;
      var box = worldRect(el);
      var obs = wrapper ? worldRect(wrapper) : box;
      nodes[el.dataset.fid] = { box:box, obs:{ l:Math.min(obs.l,box.l), t:Math.min(obs.t,box.t), r:Math.max(obs.r,box.r), b:Math.max(obs.b,box.b) } };
    });

    var edges = [];
    state.main.calls.forEach(function(fid){ edges.push({ src:'__main__', tgt:fid }); });
    allContainers().forEach(function(c){
      c.functions.forEach(function(f){
        f.calls.forEach(function(cid){ edges.push({ src:f.id, tgt:cid }); });
      });
    });
    if(focusId){
      edges = edges.filter(function(e){ return e.src===focusId || e.tgt===focusId; });
    }
    edges = edges.filter(function(e){ return nodes[e.src] && nodes[e.tgt]; });

    var sigParts = [view.arrowWidth];
    Object.keys(nodes).sort().forEach(function(id){
      var n = nodes[id];
      sigParts.push(id, Math.round(n.box.l*2), Math.round(n.box.t*2), Math.round(n.box.r*2), Math.round(n.box.b*2),
        Math.round(n.obs.l*2), Math.round(n.obs.t*2), Math.round(n.obs.r*2), Math.round(n.obs.b*2));
    });
    edges.forEach(function(e){ sigParts.push(e.src+'>'+e.tgt); });
    return { nodes:nodes, edges:edges, sig:sigParts.join(','), ox:ox, oy:oy };
  }

  // Binary min-heap keyed by f-score (parallel typed arrays, grows on demand).
  function MinHeap(){
    this.keys = new Float64Array(1024); this.vals = new Int32Array(1024); this.size = 0;
  }
  MinHeap.prototype.push = function(k, v){
    if(this.size === this.keys.length){
      var nk = new Float64Array(this.size*2); nk.set(this.keys); this.keys = nk;
      var nv = new Int32Array(this.size*2); nv.set(this.vals); this.vals = nv;
    }
    var i = this.size++, keys = this.keys, vals = this.vals;
    while(i > 0){
      var p = (i - 1) >> 1;
      if(keys[p] <= k) break;
      keys[i] = keys[p]; vals[i] = vals[p]; i = p;
    }
    keys[i] = k; vals[i] = v;
  };
  MinHeap.prototype.pop = function(){
    var keys = this.keys, vals = this.vals, top = vals[0];
    var n = --this.size;
    if(n > 0){
      var k = keys[n], v = vals[n], i = 0;
      while(true){
        var l = 2*i + 1;
        if(l >= n) break;
        var r = l + 1, c = (r < n && keys[r] < keys[l]) ? r : l;
        if(keys[c] >= k) break;
        keys[i] = keys[c]; vals[i] = vals[c]; i = c;
      }
      keys[i] = k; vals[i] = v;
    }
    return top;
  };

  function simplifyPoints(pts){
    var out = [];
    pts.forEach(function(p){
      var last = out[out.length-1];
      if(last && Math.abs(last[0]-p[0]) < 0.01 && Math.abs(last[1]-p[1]) < 0.01) return;
      out.push([p[0], p[1]]);
    });
    var i = 1;
    while(i < out.length - 1){
      var a = out[i-1], b = out[i], c = out[i+1];
      if((Math.abs(a[0]-b[0]) < 0.01 && Math.abs(b[0]-c[0]) < 0.01) || (Math.abs(a[1]-b[1]) < 0.01 && Math.abs(b[1]-c[1]) < 0.01)){
        out.splice(i, 1);
      } else i++;
    }
    return out;
  }

  function lowerBound(arr, v){ var lo=0, hi=arr.length; while(lo<hi){ var m=(lo+hi)>>1; if(arr[m]<v) lo=m+1; else hi=m; } return lo; }
  function upperBound(arr, v){ var lo=0, hi=arr.length; while(lo<hi){ var m=(lo+hi)>>1; if(arr[m]<=v) lo=m+1; else hi=m; } return lo; }

  function uniqSorted(values){
    values.sort(function(a,b){ return a-b; });
    var out = [];
    values.forEach(function(v){ if(!out.length || v - out[out.length-1] > 0.01) out.push(v); });
    return out;
  }

  function computePorts(nodes, edges, spacing){
    var outs = {}, ins = {};
    edges.forEach(function(e, i){
      (outs[e.src] = outs[e.src] || []).push(i);
      (ins[e.tgt] = ins[e.tgt] || []).push(i);
    });
    function cx(id){ var b = nodes[id].box; return (b.l + b.r) / 2; }
    function cy(id){ var b = nodes[id].box; return (b.t + b.b) / 2; }
    var srcX = new Array(edges.length), tgtX = new Array(edges.length);
    function spread(list, id, otherOf, store){
      var box = nodes[id].box, k = list.length;
      list.sort(function(a, b){
        var oa = otherOf(edges[a]), ob = otherOf(edges[b]);
        return (cx(oa) - cx(ob)) || (cy(oa) - cy(ob)) || (a - b);
      });
      var w = box.r - box.l;
      var sp = k > 1 ? Math.min(spacing, Math.max(2, (w - 10) / (k - 1))) : 0;
      var mid = (box.l + box.r) / 2;
      list.forEach(function(ei, idx){ store[ei] = Math.round((mid + (idx - (k - 1) / 2) * sp) * 2) / 2; });
    }
    Object.keys(outs).forEach(function(id){ spread(outs[id], id, function(e){ return e.tgt; }, srcX); });
    Object.keys(ins).forEach(function(id){ spread(ins[id], id, function(e){ return e.src; }, tgtX); });
    return { srcX:srcX, tgtX:tgtX };
  }

  function elbowRoute(s, t, sObs, tObs, M){
    var y0 = sObs.b + M, y1 = tObs.t - M;
    if(y1 >= y0){
      var midY = (y0 + y1) / 2;
      return [[s.x, s.y], [s.x, midY], [t.x, midY], [t.x, t.y]];
    }
    var sideX = Math.max(sObs.r, tObs.r) + M * 2;
    return [[s.x, s.y], [s.x, y0], [sideX, y0], [sideX, y1], [t.x, y1], [t.x, t.y]];
  }

  function routeAll(input, quick){
    var nodes = input.nodes, edges = input.edges;
    var aw = Math.max(0.5, view.arrowWidth || 2);
    var M = 12;                                  // clearance kept around every box
    var LANE = Math.max(7, aw * 3.5);            // distance between parallel arrows
    var PORT = Math.max(18, view.arrowWidth * 5); // distance between ports on a box edge (see anchorMinWidth)
    var ports = computePorts(nodes, edges, PORT);

    var routes = edges.map(function(e, i){
      var sn = nodes[e.src], tn = nodes[e.tgt];
      return { src:e.src, tgt:e.tgt, s:{ x:ports.srcX[i], y:sn.box.b }, t:{ x:ports.tgtX[i], y:tn.box.t }, sObs:sn.obs, tObs:tn.obs, points:null };
    });
    if(quick || !routes.length){
      routes.forEach(function(r){ r.points = simplifyPoints(elbowRoute(r.s, r.t, r.sObs, r.tObs, M)); });
      return routes;
    }

    // ---- grid ----
    var obsList = Object.keys(nodes).map(function(id){ return nodes[id].obs; });
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    var xsRaw = [], ysRaw = [];
    obsList.forEach(function(o){
      xsRaw.push(o.l - M, o.r + M); ysRaw.push(o.t - M, o.b + M);
      minX = Math.min(minX, o.l); maxX = Math.max(maxX, o.r); minY = Math.min(minY, o.t); maxY = Math.max(maxY, o.b);
    });
    routes.forEach(function(r){ xsRaw.push(r.s.x, r.t.x); });
    xsRaw.push(minX - 4*M, maxX + 4*M); ysRaw.push(minY - 4*M, maxY + 4*M);
    function withMidlines(arr){
      var base = uniqSorted(arr), out = base.slice();
      for(var i=0;i<base.length-1;i++){
        if(base[i+1] - base[i] > 6*M) out.push((base[i] + base[i+1]) / 2);
      }
      return uniqSorted(out);
    }
    var xs = withMidlines(xsRaw), ys = withMidlines(ysRaw);
    var nx = xs.length, ny = ys.length, N = nx * ny;
    function xi(x){ var i = lowerBound(xs, x - 0.02); return (i < nx && Math.abs(xs[i]-x) <= 0.02) ? i : -1; }
    function yi(y){ var j = lowerBound(ys, y - 0.02); return (j < ny && Math.abs(ys[j]-y) <= 0.02) ? j : -1; }

    var nodeBlocked = new Uint8Array(N);
    var hBlocked = new Uint8Array(N); // segment (i,j)->(i+1,j)
    var vBlocked = new Uint8Array(N); // segment (i,j)->(i,j+1)
    obsList.forEach(function(o){
      var L = o.l - M, R = o.r + M, T = o.t - M, B = o.b + M;
      var i0 = upperBound(xs, L + 0.01), i1 = lowerBound(xs, R - 0.01);      // xs strictly inside (L,R): [i0, i1)
      var j0 = upperBound(ys, T + 0.01), j1 = lowerBound(ys, B - 0.01);
      var iL = lowerBound(xs, L - 0.01), iR = lowerBound(xs, R - 0.01);     // segments within [L,R]: i in [iL, iR)
      var jT = lowerBound(ys, T - 0.01), jB = lowerBound(ys, B - 0.01);
      var i, j;
      for(j=j0;j<j1;j++){
        for(i=i0;i<i1;i++) nodeBlocked[j*nx+i] = 1;
        for(i=iL;i<iR;i++) hBlocked[j*nx+i] = 1;
      }
      for(i=i0;i<i1;i++){
        for(j=jT;j<jB;j++) vBlocked[j*nx+i] = 1;
      }
    });

    var hUse = new Uint16Array(N), vUse = new Uint16Array(N);
    var nodeH = new Uint16Array(N), nodeV = new Uint16Array(N);
    var BEND = 60, CROSS = 50, SHARE = 0.08, HEUR = 1.15;
    var S = N * 4;
    var g = new Float64Array(S), came = new Int32Array(S), stamp = new Int32Array(S), closed = new Int32Array(S);
    var DX = [1, -1, 0, 0], DY = [0, 0, 1, -1]; // E, W, S(down), N(up)
    var OPP = [1, 0, 3, 2];

    function astar(sIdx, tIdx, run){
      var tx = tIdx % nx, ty = (tIdx / nx) | 0;
      var heap = new MinHeap();
      var st0 = sIdx*4 + 2; // we arrive at the start node moving down (out of the source box)
      g[st0] = 0; came[st0] = -1; stamp[st0] = run;
      heap.push(0, st0);
      var guard = 0;
      while(heap.size){
        var st = heap.pop();
        if(closed[st] === run) continue;
        closed[st] = run;
        var node = st >> 2, dir = st & 3;
        if(node === tIdx) return st;
        if(++guard > 400000) return -1;
        var ci = node % nx, cj = (node / nx) | 0, gc = g[st];
        for(var d=0; d<4; d++){
          if(d === OPP[dir]) continue;
          var ni = ci + DX[d], nj = cj + DY[d];
          if(ni < 0 || nj < 0 || ni >= nx || nj >= ny) continue;
          var nn = nj*nx + ni;
          if(nodeBlocked[nn] && nn !== tIdx) continue;
          var len, use;
          if(d < 2){
            var seg = cj*nx + Math.min(ci, ni);
            if(hBlocked[seg]) continue;
            len = Math.abs(xs[ni] - xs[ci]); use = hUse[seg];
          } else {
            var segv = Math.min(cj, nj)*nx + ci;
            if(vBlocked[segv]) continue;
            len = Math.abs(ys[nj] - ys[cj]); use = vUse[segv];
          }
          var cost = gc + len * (1 + SHARE * use) + (d !== dir ? BEND : 0);
          if(d < 2 ? nodeV[nn] : nodeH[nn]) cost += CROSS;
          if(nn === tIdx && d !== 2) cost += BEND;  // entering the target's top edge sideways = one more bend
          var ns = nn*4 + d;
          if(stamp[ns] === run && g[ns] <= cost) continue;
          stamp[ns] = run; g[ns] = cost; came[ns] = st;
          var h = (Math.abs(xs[ni] - xs[tx]) + Math.abs(ys[nj] - ys[ty])) * HEUR;
          heap.push(cost + h, ns);
        }
      }
      return -1;
    }

    // Route short arrows first: they get the direct corridors, long ones detour around them.
    var order = routes.map(function(r, i){ return i; });
    order.sort(function(a, b){
      var ra = routes[a], rb = routes[b];
      return (Math.abs(ra.s.x-ra.t.x) + Math.abs(ra.s.y-ra.t.y)) - (Math.abs(rb.s.x-rb.t.x) + Math.abs(rb.s.y-rb.t.y));
    });
    var run = 0;
    order.forEach(function(ri){
      var r = routes[ri];
      var si = xi(r.s.x), sj = yi(r.sObs.b + M), ti = xi(r.t.x), tj = yi(r.tObs.t - M);
      var end = -1;
      if(si >= 0 && sj >= 0 && ti >= 0 && tj >= 0 && !nodeBlocked[sj*nx+si]){
        run++;
        end = astar(sj*nx+si, tj*nx+ti, run);
      }
      if(end < 0){
        r.points = simplifyPoints(elbowRoute(r.s, r.t, r.sObs, r.tObs, M));
        return;
      }
      var chain = [];
      for(var st=end; st!==-1; st=came[st]) chain.push(st >> 2);
      chain.reverse();
      var pts = [[r.s.x, r.s.y]];
      chain.forEach(function(n){ pts.push([xs[n % nx], ys[(n / nx) | 0]]); });
      pts.push([r.t.x, r.t.y]);
      // book-keeping for the next arrows: used segments + which way each node is crossed
      for(var k=0;k<chain.length-1;k++){
        var a = chain[k], b = chain[k+1];
        var ai = a % nx, aj = (a / nx) | 0, bi = b % nx, bj = (b / nx) | 0;
        if(aj === bj){ hUse[aj*nx + Math.min(ai,bi)]++; nodeH[a]++; nodeH[b]++; }
        else { vUse[Math.min(aj,bj)*nx + ai]++; nodeV[a]++; nodeV[b]++; }
      }
      r.points = simplifyPoints(pts);
    });

    nudgeRoutes(routes, obsList, LANE);
    return routes;
  }

  // Spread arrows that share a corridor into separate parallel lanes.
  function nudgeRoutes(routes, obsList, LANE){
    function pass(vertical){
      var A = vertical ? 0 : 1, Bx = vertical ? 1 : 0; // A = coordinate being nudged, Bx = along the segment
      var segs = [];
      routes.forEach(function(r, ri){
        var p = r.points;
        for(var k=0;k<p.length-1;k++){
          var isV = Math.abs(p[k][0]-p[k+1][0]) < 0.01;
          if(isV !== vertical) continue;
          if(Math.abs(p[k][Bx]-p[k+1][Bx]) < 0.01) continue;
          var pinned = vertical && (k === 0 || k === p.length - 2); // port stubs stay on their port
          // turn direction at each end (sign along A of the neighbouring segment, 0 = none)
          var turnLo, turnHi;
          var lo = Math.min(p[k][Bx], p[k+1][Bx]), hi = Math.max(p[k][Bx], p[k+1][Bx]);
          var kLo = p[k][Bx] < p[k+1][Bx] ? k : k+1, kHi = kLo === k ? k+1 : k;
          function turnAt(idx, other){
            var nb = (idx === k) ? k-1 : k+2;
            if(nb < 0 || nb >= p.length) return 0;
            var d = p[nb][A] - p[idx][A];
            return Math.abs(d) < 0.01 ? 0 : (d > 0 ? 1 : -1);
          }
          turnLo = turnAt(kLo); turnHi = turnAt(kHi);
          segs.push({ ri:ri, k:k, c:p[k][A], lo:lo, hi:hi, tLo:turnLo, tHi:turnHi, pinned:pinned });
        }
      });
      var groups = {};
      segs.forEach(function(s){ var key = Math.round(s.c*4); (groups[key] = groups[key] || []).push(s); });
      Object.keys(groups).forEach(function(key){
        var list = groups[key].sort(function(a,b){ return a.lo - b.lo; });
        var cluster = [], cHi = -Infinity;
        function flush(){
          if(cluster.length > 1) assignLanes(cluster);
          cluster = [];
        }
        list.forEach(function(s){
          if(cluster.length && s.lo > cHi + 0.5){ flush(); cHi = -Infinity; }
          cluster.push(s); cHi = Math.max(cHi, s.hi);
        });
        flush();
      });

      function sgn(v){ return v > 0.01 ? 1 : (v < -0.01 ? -1 : 0); }
      function cmp(a, b){
        var votes = 0;
        // far end (hi): whichever turns first sits on the side it turns towards
        if(a.tHi !== b.tHi) votes += (a.tHi - b.tHi);
        else if(a.tHi !== 0) votes += a.tHi * sgn(b.hi - a.hi);
        // near end (lo)
        if(a.tLo !== b.tLo) votes += (a.tLo - b.tLo);
        else if(a.tLo !== 0) votes += a.tLo * sgn(a.lo - b.lo);
        return votes || (a.ri - b.ri);
      }

      function assignLanes(cluster){
        var base = cluster[0].c;
        var lo = Infinity, hi = -Infinity;
        cluster.forEach(function(s){ lo = Math.min(lo, s.lo); hi = Math.max(hi, s.hi); });
        // free space around the corridor: nearest box on each side over the cluster's extent
        var minB = -Infinity, maxB = Infinity;
        obsList.forEach(function(o){
          var oLo = vertical ? o.t : o.l, oHi = vertical ? o.b : o.r;
          if(oHi <= lo + 0.5 || oLo >= hi - 0.5) return;
          var aLo = vertical ? o.l : o.t, aHi = vertical ? o.r : o.b;
          if(aHi <= base + 0.5) minB = Math.max(minB, aHi + 3);
          else if(aLo >= base - 0.5) maxB = Math.min(maxB, aLo - 3);
        });
        var pins = cluster.filter(function(s){ return s.pinned; });
        var free = cluster.filter(function(s){ return !s.pinned; }).sort(cmp);
        if(!free.length) return;
        var n = free.length, sp = LANE, offsets = [];
        if(pins.length){
          var cand = [];
          for(var m=1; cand.length < n; m++){ cand.push(-m); cand.push(m); }
          offsets = cand.slice(0, n).sort(function(a,b){ return a-b; });
        } else {
          for(var q=0;q<n;q++) offsets.push(q - (n-1)/2);
        }
        var oMin = offsets[0], oMax = offsets[offsets.length-1];
        if(isFinite(minB) && isFinite(maxB) && oMax > oMin){
          sp = Math.max(2, Math.min(sp, (maxB - minB) / (oMax - oMin)));
        }
        var shift = 0;
        if(!pins.length){
          if(isFinite(minB) && base + oMin*sp + shift < minB) shift = minB - (base + oMin*sp);
          if(isFinite(maxB) && base + oMax*sp + shift > maxB) shift = maxB - (base + oMax*sp);
        }
        free.forEach(function(s, idx){
          var v = base + offsets[idx]*sp + shift;
          var p = routes[s.ri].points;
          p[s.k][A] = v; p[s.k+1][A] = v;
        });
      }
    }
    pass(true);
    pass(false);
    routes.forEach(function(r){ r.points = simplifyPoints(r.points); });
  }

  function roundedPath(points, radius){
    if(points.length < 3 || radius <= 0) return pointsToPath(points);
    var d = 'M '+points[0][0]+' '+points[0][1];
    for(var i=1;i<points.length-1;i++){
      var p0 = points[i-1], p1 = points[i], p2 = points[i+1];
      var l1 = Math.abs(p1[0]-p0[0]) + Math.abs(p1[1]-p0[1]);
      var l2 = Math.abs(p2[0]-p1[0]) + Math.abs(p2[1]-p1[1]);
      var r = Math.min(radius, l1/2, l2/2);
      var ax = p1[0] - Math.sign(p1[0]-p0[0])*r, ay = p1[1] - Math.sign(p1[1]-p0[1])*r;
      var bx = p1[0] + Math.sign(p2[0]-p1[0])*r, by = p1[1] + Math.sign(p2[1]-p1[1])*r;
      d += ' L '+ax+' '+ay+' Q '+p1[0]+' '+p1[1]+' '+bx+' '+by;
    }
    var last = points[points.length-1];
    return d + ' L '+last[0]+' '+last[1];
  }
  function pointsToPath(points){
    var d = 'M '+points[0][0]+' '+points[0][1];
    for(var i=1;i<points.length;i++) d += ' L '+points[i][0]+' '+points[i][1];
    return d;
  }

  function buildConnectorMarkup(rootEl, refEl, renderScale){
    renderScale = renderScale || 1;
    var input = collectRoutingInput(rootEl, refEl, renderScale);
    var routes;
    if(routeCache.sig === input.sig && routeCache.routes){
      routes = routeCache.routes;
    } else if(isInteracting){
      routes = routeAll(input, true);       // live preview while dragging; full routing on drop
    } else {
      routes = routeAll(input, false);
      routeCache = { sig:input.sig, routes:routes };
    }

    var colors = {}, colorList = [];
    var paths = '';
    var radius = 6 * renderScale;
    routes.forEach(function(r){
      var color = arrowColorFor(r.src);
      var markerId = 'arrow';
      if(color){
        if(!(color in colors)){ colors[color] = colorList.length; colorList.push(color); }
        markerId = 'arrow-c' + colors[color];
      }
      var pts = r.points.map(function(p){
        return [Math.round((p[0]*renderScale + input.ox)*10)/10, Math.round((p[1]*renderScale + input.oy)*10)/10];
      });
      paths += '<path d="'+roundedPath(pts, radius)+'" class="connector" data-src="'+esc(r.src)+'" data-tgt="'+esc(r.tgt)+'"'+
        (color ? ' style="stroke:'+color+'"' : '')+' marker-end="url(#'+markerId+')"></path>';
    });

    function marker(id, fill){
      return '<marker id="'+id+'" viewBox="0 0 10 10" refX="8.7" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse">'+
        '<path d="M0,0 L10,5 L0,10 Z" style="fill:'+fill+'"></path></marker>';
    }
    var defs = '<defs>' + marker('arrow', 'var(--line)') +
      colorList.map(function(c, i){ return marker('arrow-c'+i, c); }).join('') + '</defs>';
    return defs + paths;
  }

  function drawConnectors(){
    var svg = document.getElementById('connector-svg');
    var wrap = document.getElementById('canvas-wrap');
    var world = document.getElementById('canvas-world');
    if(!svg || !wrap || !world) return;
    var cw = wrap.clientWidth, ch = wrap.clientHeight;
    svg.setAttribute('width', cw);
    svg.setAttribute('height', ch);
    svg.setAttribute('viewBox', '0 0 '+cw+' '+ch);
    svg.innerHTML = view.showArrows ? buildConnectorMarkup(world, wrap, view.scale) : '';
    applyArrowHighlight();
  }

  // Hovering a function (or PPrinc) highlights its own arrows and fades the rest.
  var hoverFid = null;
  function applyArrowHighlight(){
    var svg = document.getElementById('connector-svg');
    if(!svg) return;
    svg.classList.toggle('has-hl', !!hoverFid);
    if(!hoverFid) return;
    svg.querySelectorAll('.connector').forEach(function(p){
      p.classList.toggle('hl', p.getAttribute('data-src') === hoverFid || p.getAttribute('data-tgt') === hoverFid);
    });
  }
  function setHoverFid(id){
    if(id === hoverFid) return;
    hoverFid = id;
    applyArrowHighlight();
  }

  // ---- View: pan & zoom ----
  function applyTransform(){
    var world = document.getElementById('canvas-world');
    if(world) world.style.transform = 'translate('+view.x+'px,'+view.y+'px) scale('+view.scale+')';
    scheduleLayout();
  }
  function zoomAt(px, py, factor){
    var newScale = Math.min(2.5, Math.max(MIN_ZOOM, view.scale * factor));
    var worldX = (px - view.x) / view.scale, worldY = (py - view.y) / view.scale;
    view.x = px - worldX * newScale;
    view.y = py - worldY * newScale;
    view.scale = newScale;
    applyTransform(); saveViewDebounced();
  }
  // Large diagrams need to be zoomed out further than small ones to be seen whole.
  var MIN_ZOOM = 0.05;
  // Fits everything currently shown (PPrinc, its functions, the visible units) in the canvas.
  function fitView(){
    var world = document.getElementById('canvas-world');
    var wrap = document.getElementById('canvas-wrap');
    if(!world || !wrap) return false;
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    Array.prototype.forEach.call(world.children, function(el){
      if(!el.matches('.main-box, .func-node, .unit-diagram')) return;
      if(el.style.display === 'none' || !el.offsetWidth) return;
      minX = Math.min(minX, el.offsetLeft); minY = Math.min(minY, el.offsetTop);
      maxX = Math.max(maxX, el.offsetLeft + el.offsetWidth); maxY = Math.max(maxY, el.offsetTop + el.offsetHeight);
    });
    if(!isFinite(minX)) return false;
    var margin = 40;
    var cw = wrap.clientWidth, ch = wrap.clientHeight;
    var scale = Math.min((cw - 2*margin) / (maxX - minX), (ch - 2*margin) / (maxY - minY), 1);
    scale = Math.min(2.5, Math.max(MIN_ZOOM, scale));
    view.scale = scale;
    view.x = (cw - (maxX - minX) * scale) / 2 - minX * scale;
    view.y = (ch - (maxY - minY) * scale) / 2 - minY * scale;
    applyTransform(); saveViewDebounced();
    return true;
  }
  function resetView(){
    if(fitView()) return;
    view.x = 80; view.y = 60; view.scale = 1;
    applyTransform(); saveViewDebounced();
  }

  // ---- Display settings: arrow thickness & text size (wide, freely adjustable ranges) ----
  function clampNum(v, min, max){ return Math.max(min, Math.min(max, v)); }
  function syncArrowWidthInputs(){
    var r = document.querySelector('[data-action="arrow-width-range"]');
    if(r) r.value = view.arrowWidth;
    var n = document.querySelector('[data-action="arrow-width-number"]');
    if(n) n.value = view.arrowWidth;
  }
  function syncTextScaleInputs(){
    var r = document.querySelector('[data-action="text-scale-range"]');
    if(r) r.value = view.textScale;
    var n = document.querySelector('[data-action="text-scale-number"]');
    if(n) n.value = view.textScale;
  }
  function applyDisplaySettings(){
    document.documentElement.style.setProperty('--arrow-width', view.arrowWidth + 'px');
    document.documentElement.style.setProperty('--text-scale', view.textScale);
    scheduleLayout();
  }

  // ---- Mode: Édition (full editing) vs Consultation (read-only, canvas-focused) ----
  function setMode(mode){
    if(mode !== 'edit' && mode !== 'view') return;
    view.mode = mode;
    saveViewDebounced();
    deselectTouchArmed();
    if(mode === 'edit'){
      exitFocus();
    } else {
      funcForm = null;
    }
    document.getElementById('app').classList.toggle('mode-view', mode === 'view');
    document.querySelectorAll('.dropdown-menu').forEach(function(m){ m.hidden = true; });
    var modeSelectEl = document.querySelector('.mode-select');
    if(modeSelectEl) modeSelectEl.value = mode;
    render();
  }

  function displayNameFor(id){
    if(id === '__main__') return state.main.name || 'PPrinc';
    var res = findFunc(id);
    return res ? res.func.name : id;
  }

  function computeFocusSet(id){
    var set = new Set([id]);
    var ownCalls = (id === '__main__') ? state.main.calls : ((findFunc(id)||{}).func||{}).calls;
    (ownCalls || []).forEach(function(c){ set.add(c); });
    if(state.main.calls.indexOf(id) !== -1) set.add('__main__');
    allContainers().forEach(function(c){
      c.functions.forEach(function(f){
        if((f.calls||[]).indexOf(id) !== -1) set.add(f.id);
      });
    });
    return set;
  }

  function enterFocus(id){
    focusId = id;
    focusSet = computeFocusSet(id);
    var bar = document.getElementById('focus-bar');
    var text = document.getElementById('focus-bar-text');
    if(text){
      var name = displayNameFor(id);
      var extra = focusSet.size - 1;
      text.textContent = extra > 0
        ? ('Affichage limité à « ' + name + ' » et ' + extra + ' fonction' + (extra>1?'s':'') + ' liée' + (extra>1?'s':'') + '.')
        : ('Affichage limité à « ' + name + ' », qui n’appelle et n’est appelée par aucune autre fonction.');
    }
    if(bar) bar.hidden = false;
    applyFocusVisibility();
    scheduleLayout();
  }

  function exitFocus(){
    focusId = null;
    focusSet = null;
    var bar = document.getElementById('focus-bar');
    if(bar) bar.hidden = true;
    applyFocusVisibility();
    scheduleLayout();
  }

  // ---- "Affichage" dropdown (both modes): arrows on/off, coloured arrows, unit visibility ----
  function renderViewOptionsPanel(){
    var box = document.getElementById('view-options-units');
    var arrowsCb = document.querySelector('[data-action="toggle-show-arrows"]');
    if(arrowsCb) arrowsCb.checked = view.showArrows;
    var colorCb = document.querySelector('[data-action="toggle-color-arrows"]');
    if(colorCb) colorCb.checked = view.colorArrows;
    if(!box) return;
    var items = [{ id:'__main__', name: state.main.name || 'Programme principal' }]
      .concat(state.units.map(function(u){ return { id:u.id, name: u.name || 'Unité sans nom', color:u.color }; }));
    box.innerHTML = items.map(function(it){
      var checked = isContainerShown(it.id) ? ' checked' : '';
      var dot = it.color ? '<span class="unit-dot" style="background:'+it.color.bg+';border-color:'+it.color.border+'"></span>' : '<span class="unit-dot main-dot"></span>';
      return '<label class="dropdown-checkbox"><input type="checkbox" data-action="toggle-unit-filter" data-uid="'+esc(it.id)+'"'+checked+'/> '+dot+esc(it.name)+'</label>';
    }).join('');
  }
  function afterVisibilityChange(){
    saveViewDebounced();
    applyFocusVisibility();
    renderSidebar();
    renderViewOptionsPanel();
    scheduleLayout();
  }
  function toggleUnitFilter(id){
    var i = view.hiddenUnits.indexOf(id);
    if(i === -1) view.hiddenUnits.push(id); else view.hiddenUnits.splice(i, 1);
    afterVisibilityChange();
  }
  function setAllUnitsShown(shown){
    view.hiddenUnits = shown ? [] : state.units.map(function(u){ return u.id; });
    afterVisibilityChange();
  }

  // Shows/hides DOM nodes to match focusSet — layoutUnitBox and buildConnectorMarkup both
  // skip hidden nodes, so a focused view never measures or routes around something unseen.
  function applyFocusVisibility(){
    var world = document.getElementById('canvas-world');
    if(!world) return;
    var mainAllowed = isContainerShown('__main__');
    var mainBox = world.querySelector('.main-box');
    if(mainBox) mainBox.style.display = ((!focusSet || focusSet.has('__main__')) && mainAllowed) ? '' : 'none';

    world.querySelectorAll('.func-node').forEach(function(node){
      var id = node.dataset.fnode;
      var inFocus = !focusSet || focusSet.has(id);
      var res = findFunc(id);
      var manuallyHidden = !!(res && res.func.hidden);
      var allowedByFilter = !!res && isContainerShown(res.containerId);
      node.style.display = (inFocus && !manuallyHidden && allowedByFilter) ? '' : 'none';
    });

    world.querySelectorAll('.unit-diagram').forEach(function(sec){
      var uid = sec.dataset.uid;
      var allowedByFilter = isContainerShown(uid);
      if(!allowedByFilter){ sec.style.display = 'none'; return; }
      var nodes = sec.querySelectorAll('.func-node');
      if(nodes.length === 0){ sec.style.display = ''; return; }
      var anyVisible = Array.prototype.some.call(nodes, function(n){ return n.style.display !== 'none'; });
      sec.style.display = anyVisible ? '' : 'none';
    });
  }

  // ---- Collision helpers (units, and functions within the same area, must not overlap) ----
  function rectsOverlap(a,b){
    return a.left < b.left+b.width && a.left+a.width > b.left && a.top < b.top+b.height && a.top+a.height > b.top;
  }
  function rectFromStyle(el){
    return { left: parseFloat(el.style.left)||0, top: parseFloat(el.style.top)||0, width: el.offsetWidth, height: el.offsetHeight };
  }
  function otherUnitRects(excludeId){
    var world = document.getElementById('canvas-world');
    return state.units.filter(function(u){ return u.id!==excludeId; }).map(function(u){
      var el = world ? world.querySelector('.unit-diagram[data-uid="'+cssEscape(u.id)+'"]') : null;
      return el
        ? { left: parseFloat(el.style.left)||0, top: parseFloat(el.style.top)||0, width: el.offsetWidth, height: el.offsetHeight }
        : { left:u.x, top:u.y, width:u.w||DEFAULT_UNIT_W, height:u.h||DEFAULT_UNIT_H };
    });
  }
  // Main-level elements = PPrinc box + the main program's own free-floating functions
  // (i.e. everything at the top level of the canvas, not nested inside a unit).
  function mainLevelElementRects(world, excludeEl){
    var arr = [];
    var mb = world.querySelector('.main-box');
    if(mb && mb!==excludeEl) arr.push(rectFromStyle(mb));
    world.querySelectorAll('.func-node').forEach(function(n){
      if(n===excludeEl) return;
      if(!n.closest('.unit-body')) arr.push(rectFromStyle(n));
    });
    return arr;
  }
  // Functions within the same unit must not overlap each other.
  function siblingFuncRects(bodyEl, excludeNode){
    var arr = [];
    bodyEl.querySelectorAll('.func-node').forEach(function(n){
      if(n!==excludeNode) arr.push(rectFromStyle(n));
    });
    return arr;
  }
  function axisSlide(nx, ny, lastX, lastY, w, h, obstacles){
    var testX = { left:nx, top:lastY, width:w, height:h };
    var xOk = !obstacles.some(function(o){ return rectsOverlap(testX,o); });
    var fx = xOk ? nx : lastX;
    var testY = { left:fx, top:ny, width:w, height:h };
    var yOk = !obstacles.some(function(o){ return rectsOverlap(testY,o); });
    var fy = yOk ? ny : lastY;
    return { x:fx, y:fy };
  }

  // ---- Dragging (units, functions, main) ----
  function makeDraggable(handleEl, movedEl, onMove, onEnd, getBounds, resolveCollision){
    handleEl.addEventListener('pointerdown', function(e){
      if(view.mode !== 'edit') return;
      if(!(IS_TOUCH_PRIMARY && e.pointerType === 'touch') && e.button !== undefined && e.button !== 0) return;

      if(IS_TOUCH_PRIMARY && e.pointerType === 'touch'){
        var armKey = movedEl.classList.contains('main-box') ? '__main__' : (movedEl.dataset.uid || movedEl.dataset.fnode);
        if(armedElId !== armKey){
          e.preventDefault();
          e.stopPropagation();
          setArmed(armKey, movedEl);
          return;
        }
      }

      var startX = e.clientX, startY = e.clientY;
      var startLeft = parseFloat(movedEl.style.left) || 0;
      var startTop = parseFloat(movedEl.style.top) || 0;
      var bounds = getBounds ? getBounds() : null;
      var lastX = startLeft, lastY = startTop;
      var moved = false;
      try{ handleEl.setPointerCapture(e.pointerId); }catch(err){}
      movedEl.classList.add('dragging');
      e.stopPropagation();

      function onPointerMove(ev){
        var dx = (ev.clientX - startX) / view.scale;
        var dy = (ev.clientY - startY) / view.scale;
        if(!moved && (Math.abs(dx) > 3 || Math.abs(dy) > 3)){ moved = true; isInteracting = true; }
        if(!moved) return;
        var nx = startLeft + dx, ny = startTop + dy;

        if(bounds){
          nx = Math.min(Math.max(bounds.minX, nx), bounds.maxX);
          ny = Math.min(Math.max(bounds.minY, ny), bounds.maxY);
        }
        if(resolveCollision){
          var r = resolveCollision(nx, ny, lastX, lastY, movedEl.offsetWidth, movedEl.offsetHeight);
          nx = r.x; ny = r.y;
        }
        lastX = nx; lastY = ny;

        movedEl.style.left = nx + 'px';
        movedEl.style.top = ny + 'px';
        onMove(nx, ny);
        scheduleLayout();
      }
      function onPointerUp(){
        try{ handleEl.releasePointerCapture(e.pointerId); }catch(err){}
        movedEl.classList.remove('dragging');
        document.removeEventListener('pointermove', onPointerMove);
        document.removeEventListener('pointerup', onPointerUp);
        isInteracting = false;
        if(moved){ onEnd(); layoutAndDraw(); }
      }
      document.addEventListener('pointermove', onPointerMove);
      document.addEventListener('pointerup', onPointerUp);
      e.preventDefault();
    });
  }

  function makeResizable(handleEl, unit){
    handleEl.addEventListener('pointerdown', function(e){
      if(view.mode !== 'edit') return;
      if(e.button !== undefined && e.button !== 0) return;
      e.stopPropagation();
      var world = document.getElementById('canvas-world');
      var sectionEl = world.querySelector('.unit-diagram[data-uid="'+unit.id+'"]');
      var bodyEl = world.querySelector('.unit-body[data-uid="'+unit.id+'"]');
      var startX = e.clientX, startY = e.clientY;
      var startW = sectionEl.offsetWidth;
      var startBodyH = bodyEl.offsetHeight;
      var headerH = sectionEl.offsetHeight - startBodyH;
      var lastW = startW, lastBodyH = startBodyH;
      try{ handleEl.setPointerCapture(e.pointerId); }catch(err){}
      isInteracting = true;

      function onPointerMove(ev){
        var dx = (ev.clientX - startX) / view.scale;
        var dy = (ev.clientY - startY) / view.scale;
        var candW = Math.max(MIN_UNIT_W, startW + dx);
        var candBodyH = Math.max(MIN_UNIT_H, startBodyH + dy);

        var others = otherUnitRects(unit.id).concat(mainLevelElementRects(world));
        var testW = { left:unit.x, top:unit.y, width:candW, height: lastBodyH+headerH };
        var wOk = !others.some(function(o){ return rectsOverlap(testW,o); });
        var fw = wOk ? candW : lastW;

        var testH = { left:unit.x, top:unit.y, width:fw, height: candBodyH+headerH };
        var hOk = !others.some(function(o){ return rectsOverlap(testH,o); });
        var fBodyH = hOk ? candBodyH : lastBodyH;

        lastW = fw; lastBodyH = fBodyH;
        unit.w = fw; unit.h = fBodyH;
        scheduleLayout();
      }
      function onPointerUp(){
        try{ handleEl.releasePointerCapture(e.pointerId); }catch(err){}
        document.removeEventListener('pointermove', onPointerMove);
        document.removeEventListener('pointerup', onPointerUp);
        isInteracting = false;
        saveState();
        layoutAndDraw();
      }
      document.addEventListener('pointermove', onPointerMove);
      document.addEventListener('pointerup', onPointerUp);
      e.preventDefault();
    });
  }

  function attachDragHandlers(){
    var world = document.getElementById('canvas-world');

    var mainBox = world.querySelector('.main-box');
    if(mainBox){
      makeDraggable(mainBox, mainBox, function(nx, ny){ state.main.x = nx; state.main.y = ny; }, saveState, null,
        function(nx, ny, lastX, lastY, w, h){
          var obstacles = otherUnitRects(null).concat(mainLevelElementRects(world, mainBox));
          return axisSlide(nx, ny, lastX, lastY, w, h, obstacles);
        });
    }

    world.querySelectorAll('.unit-diagram').forEach(function(sec){
      var unitId = sec.dataset.uid;
      var head = sec.querySelector('.unit-diagram-head');
      makeDraggable(head, sec, function(nx, ny){
        var u = getUnit(unitId);
        if(u){ u.x = nx; u.y = ny; }
      }, saveState, null, function(nx, ny, lastX, lastY, w, h){
        var obstacles = otherUnitRects(unitId).concat(mainLevelElementRects(world));
        return axisSlide(nx, ny, lastX, lastY, w, h, obstacles);
      });
      var handle = sec.querySelector('.resize-handle');
      var unit = getUnit(unitId);
      if(handle && unit) makeResizable(handle, unit);
    });

    world.querySelectorAll('.func-node').forEach(function(node){
      var funcId = node.dataset.fnode;
      var bodyEl = node.closest('.unit-body');
      var getBounds = bodyEl ? function(){
        var bw = bodyEl.clientWidth, bh = bodyEl.clientHeight;
        var nw = node.offsetWidth, nh = node.offsetHeight;
        return { minX:0, minY:0, maxX: Math.max(0, bw-nw), maxY: Math.max(0, bh-nh) };
      } : null;
      var resolveFuncCollision = function(nx, ny, lastX, lastY, w, h){
        var obstacles = bodyEl ? siblingFuncRects(bodyEl, node) : otherUnitRects(null).concat(mainLevelElementRects(world, node));
        return axisSlide(nx, ny, lastX, lastY, w, h, obstacles);
      };
      makeDraggable(node, node, function(nx, ny){
        var res = findFunc(funcId);
        if(res){ res.func.x = nx; res.func.y = ny; }
      }, saveState, getBounds, resolveFuncCollision);
    });
  }

  // ---- Sidebar resize (drag the handle between the panel and the canvas) ----
  function clampSidebarWidth(w){
    var minW = 260, maxW = Math.min(720, window.innerWidth * 0.7);
    return Math.max(minW, Math.min(maxW, w));
  }
  function initSidebarResize(){
    var handle = document.getElementById('sidebar-resize-handle');
    var sidebar = document.getElementById('sidebar');
    if(!handle || !sidebar) return;
    handle.addEventListener('pointerdown', function(e){
      if(e.button !== undefined && e.button !== 0) return;
      e.preventDefault();
      var startX = e.clientX;
      var startW = sidebar.getBoundingClientRect().width;
      try{ handle.setPointerCapture(e.pointerId); }catch(err){}
      handle.classList.add('resizing');

      function onMove(ev){
        var w = clampSidebarWidth(startW + (ev.clientX - startX));
        sidebar.style.width = w + 'px';
        view.sidebarWidth = w;
        scheduleLayout();
      }
      function onUp(){
        try{ handle.releasePointerCapture(e.pointerId); }catch(err){}
        handle.classList.remove('resizing');
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        saveViewDebounced();
      }
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
    });
  }

  // ---- Canvas panning (background drag) ----
  // ---- Desktop / mouse / pen: the original pan+zoom logic, untouched by any of the
  // touch work below — this is exactly what ran before tablet/phone support existed. ----
  function initPanZoomDesktop(){
    var wrap = document.getElementById('canvas-wrap');
    var panState = null; // function-scoped so the double-click detector below can see it

    wrap.addEventListener('pointerdown', function(e){
      if(e.target.closest('.zoom-controls, .focus-bar')) return;
      if(view.mode === 'edit' && e.target.closest('.unit-diagram, .func-node, .main-box')) return;
      if(e.button !== undefined && e.button !== 0) return;
      e.preventDefault();
      panState = { pointerId:e.pointerId, startX:e.clientX, startY:e.clientY, startViewX:view.x, startViewY:view.y, moved:false };
      try{ wrap.setPointerCapture(e.pointerId); }catch(err){}
      wrap.classList.add('panning');

      function onMove(ev){
        if(!panState || ev.pointerId !== panState.pointerId) return;
        var dx = ev.clientX - panState.startX, dy = ev.clientY - panState.startY;
        if(!panState.moved && (Math.abs(dx) > 3 || Math.abs(dy) > 3)) panState.moved = true;
        if(!panState.moved) return;
        view.x = panState.startViewX + dx; view.y = panState.startViewY + dy;
        applyTransform();
      }
      function onUp(ev){
        try{ wrap.releasePointerCapture(ev.pointerId); }catch(err){}
        wrap.classList.remove('panning');
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        if(panState && panState.moved) saveViewDebounced();
        panState = null;
      }
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
    });

    wrap.addEventListener('wheel', function(e){
      e.preventDefault();
      var rect = wrap.getBoundingClientRect();
      var factor = e.deltaY < 0 ? 1.1 : (1/1.1);
      zoomAt(e.clientX - rect.left, e.clientY - rect.top, factor);
    }, { passive:false });

    // Manual double-click detection (not the native dblclick event): preventDefault() on
    // pointerdown — needed so dragging over a box still pans in Consultation mode —
    // suppresses the browser's synthesized dblclick for that same interaction, so a plain
    // click-timing check is used instead. Pointer capture also redirects e.target on
    // pointerup to the capturing element, so elementFromPoint finds the real target.
    // Registered here (before onUp attaches on each pointerdown) so it reliably runs first.
    var lastClick = { time:0, id:null };
    document.addEventListener('pointerup', function(e){
      var panMoved = !!(panState && panState.pointerId === e.pointerId && panState.moved);
      if(view.mode !== 'view') return;
      if(panMoved){ lastClick = { time:0, id:null }; return; }
      var el = document.elementFromPoint(e.clientX, e.clientY);
      var target = el ? el.closest('[data-fid]') : null;
      if(!target){ lastClick = { time:0, id:null }; return; }
      var now = Date.now();
      var fid = target.dataset.fid;
      if(lastClick.id === fid && (now - lastClick.time) < 400){
        enterFocus(fid);
        lastClick = { time:0, id:null };
      } else {
        lastClick = { time:now, id:fid };
      }
    });

    applyTransform();
  }

  // ---- Touch (phones/tablets): one finger pans, two fingers pinch-zoom, double-tap
  // isolates a function in Consultation mode. Entirely separate code path from desktop —
  // only ever initialized when the device's primary pointer is touch. ----
  function initPanZoomTouch(){
    var wrap = document.getElementById('canvas-wrap');
    var activePointers = {}; // pointerId -> {x,y}
    var panState = null;
    var pinchState = null;

    function dist(p1, p2){ return Math.hypot(p1.x-p2.x, p1.y-p2.y); }
    function mid(p1, p2){ return { x:(p1.x+p2.x)/2, y:(p1.y+p2.y)/2 }; }
    function startPan(pointerId, x, y){
      panState = { pointerId:pointerId, startX:x, startY:y, startViewX:view.x, startViewY:view.y, moved:false };
    }
    function startPinch(){
      var ids = Object.keys(activePointers);
      var p1 = activePointers[ids[0]], p2 = activePointers[ids[1]];
      pinchState = {
        id1:ids[0], id2:ids[1],
        startDist: dist(p1,p2) || 1,
        startScale: view.scale,
        startMid: mid(p1,p2),
        startViewX: view.x, startViewY: view.y
      };
    }

    wrap.addEventListener('pointerdown', function(e){
      if(e.target.closest('.zoom-controls, .focus-bar')) return;
      // In Édition, a finger landing on a box is left to the tap-then-drag handling
      // instead; in Consultation, nothing is draggable, so pan/pinch may start anywhere.
      if(view.mode === 'edit' && e.target.closest('.unit-diagram, .func-node, .main-box')) return;
      e.preventDefault();
      deselectTouchArmed();
      activePointers[e.pointerId] = { x:e.clientX, y:e.clientY };
      try{ wrap.setPointerCapture(e.pointerId); }catch(err){}
      var ids = Object.keys(activePointers);
      if(ids.length === 1){
        panState = null; pinchState = null;
        startPan(e.pointerId, e.clientX, e.clientY);
        wrap.classList.add('panning');
      } else if(ids.length === 2){
        panState = null;
        wrap.classList.remove('panning');
        startPinch();
      }
    });

    document.addEventListener('pointermove', function(ev){
      if(!(ev.pointerId in activePointers)) return;
      activePointers[ev.pointerId] = { x:ev.clientX, y:ev.clientY };

      if(pinchState){
        var p1 = activePointers[pinchState.id1], p2 = activePointers[pinchState.id2];
        if(!p1 || !p2) return;
        var newDist = dist(p1, p2);
        var factor = newDist / pinchState.startDist;
        var newScale = Math.min(2.5, Math.max(MIN_ZOOM, pinchState.startScale * factor));
        var rect = wrap.getBoundingClientRect();
        var startMx = pinchState.startMid.x - rect.left, startMy = pinchState.startMid.y - rect.top;
        var mp = mid(p1, p2);
        var mx = mp.x - rect.left, my = mp.y - rect.top;
        var worldX = (startMx - pinchState.startViewX) / pinchState.startScale;
        var worldY = (startMy - pinchState.startViewY) / pinchState.startScale;
        view.x = mx - worldX * newScale;
        view.y = my - worldY * newScale;
        view.scale = newScale;
        applyTransform();
        return;
      }
      if(panState && ev.pointerId === panState.pointerId){
        var dx = ev.clientX - panState.startX, dy = ev.clientY - panState.startY;
        if(!panState.moved && (Math.abs(dx) > 3 || Math.abs(dy) > 3)) panState.moved = true;
        if(!panState.moved) return;
        view.x = panState.startViewX + dx; view.y = panState.startViewY + dy;
        applyTransform();
      }
    });

    // Double-tap isolates a function in Consultation mode — touch doesn't reliably
    // synthesize a native dblclick, so this is detected manually. Pointer capture (set
    // above so a drag starting on a box still pans) redirects e.target on pointerup to
    // the capturing element, so elementFromPoint is used to find what's really underneath.
    // Registered before the pan-ending listener below so panState/pinchState can still be
    // read here before that listener clears them.
    var lastTap = { time:0, id:null };
    document.addEventListener('pointerup', function(e){
      if(view.mode !== 'view') return;
      if(pinchState){ lastTap = { time:0, id:null }; return; }
      if(panState && panState.pointerId === e.pointerId && panState.moved){ lastTap = { time:0, id:null }; return; }
      var el = document.elementFromPoint(e.clientX, e.clientY);
      var target = el ? el.closest('[data-fid]') : null;
      if(!target){ lastTap = { time:0, id:null }; return; }
      var now = Date.now();
      var fid = target.dataset.fid;
      if(lastTap.id === fid && (now - lastTap.time) < 400){
        enterFocus(fid);
        lastTap = { time:0, id:null };
      } else {
        lastTap = { time:now, id:fid };
      }
    });

    document.addEventListener('pointerup', onEnd);
    document.addEventListener('pointercancel', onEnd);
    function onEnd(ev){
      if(!(ev.pointerId in activePointers)) return;
      delete activePointers[ev.pointerId];
      try{ wrap.releasePointerCapture(ev.pointerId); }catch(err){}
      var ids = Object.keys(activePointers);
      if(panState && ev.pointerId === panState.pointerId){
        wrap.classList.remove('panning');
        if(panState.moved) saveViewDebounced();
        panState = null;
      }
      if(pinchState && (ev.pointerId === pinchState.id1 || ev.pointerId === pinchState.id2)){
        saveViewDebounced();
        pinchState = null;
        if(ids.length === 1){
          // one finger remains on screen: resume panning from here instead of jumping
          var p = activePointers[ids[0]];
          startPan(+ids[0], p.x, p.y);
          panState.moved = true;
          wrap.classList.add('panning');
        }
      }
    }

    applyTransform();
  }

  // ---- Downloads capability ----
  function getDownloadsCapability(){
    if(!downloadsCapPromise){
      if(window.claude && typeof window.claude.use === 'function'){
        downloadsCapPromise = window.claude.use('downloads').catch(function(){ return null; });
      } else {
        downloadsCapPromise = Promise.resolve(null);
      }
    }
    return downloadsCapPromise;
  }
  function legacyDownload(filename, blob){
    try{
      var url = URL.createObjectURL(blob);
      var link = document.createElement('a');
      link.href = url; link.download = filename;
      document.body.appendChild(link); link.click(); document.body.removeChild(link);
      setTimeout(function(){ URL.revokeObjectURL(url); }, 4000);
      return true;
    }catch(e){
      alert("Le téléchargement n'est pas disponible dans cet environnement.");
      return false;
    }
  }
  function saveFile(filename, blob){
    return getDownloadsCapability().then(function(cap){
      if(cap && typeof cap.save === 'function'){
        return cap.save({ filename:filename, data:blob }).then(function(){ return true; }).catch(function(err){
          if(err && err.code === 'declined') return false;
          return legacyDownload(filename, blob);
        });
      }
      return legacyDownload(filename, blob);
    });
  }

  // ---- Whole-project download / import (portable backup, restores everything) ----
  function exportStateFile(){
    var payload = Object.assign({}, state, { arrowWidth: view.arrowWidth, textScale: view.textScale });
    var json = JSON.stringify(payload, null, 2);
    var blob = new Blob([json], { type:'application/json' });
    saveFile('analyse-descendante.json', blob).then(function(ok){
      if(!ok) alert('Le téléchargement a été annulé ou n’est pas disponible ici.');
    });
  }
  function importStateFile(file){
    var reader = new FileReader();
    reader.onload = function(){
      var parsed;
      try{ parsed = JSON.parse(String(reader.result)); }
      catch(e){ alert('Impossible de lire ce fichier : ce n’est pas un JSON valide.'); return; }
      var migrated = migrate(parsed);
      if(!migrated){ alert('Ce fichier ne correspond pas au format attendu.'); return; }
      if(!confirm('Remplacer l’analyse actuelle par le contenu de ce fichier ?')) return;
      state = migrated;
      view.hiddenUnits = [];
      collapsedSidebarSections.clear();
      if(typeof parsed.arrowWidth === 'number') view.arrowWidth = clampNum(parsed.arrowWidth, 0, 10);
      if(typeof parsed.textScale === 'number') view.textScale = clampNum(parsed.textScale, 0, 20);
      funcForm = null;
      saveState(); saveViewDebounced();
      syncArrowWidthInputs(); syncTextScaleInputs(); applyDisplaySettings();
      render();
      requestAnimationFrame(function(){ requestAnimationFrame(fitView); }); // show the imported diagram whole
    };
    reader.onerror = function(){ alert('Erreur de lecture du fichier.'); };
    reader.readAsText(file);
  }

  // ---- Export: clean off-screen snapshot with margins, independent of current pan/zoom ----
  var EXPORT_MARGIN = 56;

  function buildExportSnapshot(){
    var world = document.getElementById('canvas-world');
    var probe = world.querySelector('.world-origin');
    var worldRect = (probe || world).getBoundingClientRect();
    var minX=Infinity, minY=Infinity, maxX=-Infinity, maxY=-Infinity;

    // The image is cropped to what is actually shown: hidden units/functions (display:none,
    // which report an empty rect at the screen origin) must not stretch the bounds.
    var boxEls = world.querySelectorAll('.unit-diagram, .main-box, .func-node');
    boxEls.forEach(function(el){
      if(!el.getClientRects().length) return;
      var r = el.getBoundingClientRect();
      if(r.width === 0 && r.height === 0) return;
      var l = (r.left - worldRect.left) / view.scale;
      var t = (r.top - worldRect.top) / view.scale;
      var w_ = r.width / view.scale, h_ = r.height / view.scale;
      minX = Math.min(minX, l); minY = Math.min(minY, t);
      maxX = Math.max(maxX, l + w_); maxY = Math.max(maxY, t + h_);
    });
    // Arrows can detour slightly outside the boxes: include them too (cached routes are in
    // the same world coordinates).
    if(view.showArrows && routeCache.routes){
      routeCache.routes.forEach(function(r){
        r.points.forEach(function(p){
          minX = Math.min(minX, p[0] - 6); minY = Math.min(minY, p[1] - 6);
          maxX = Math.max(maxX, p[0] + 6); maxY = Math.max(maxY, p[1] + 6);
        });
      });
    }
    if(!isFinite(minX)){ minX=0; minY=0; maxX=400; maxY=300; }

    var w = (maxX - minX) + EXPORT_MARGIN*2;
    var h = (maxY - minY) + EXPORT_MARGIN*2;
    var shiftX = EXPORT_MARGIN - minX, shiftY = EXPORT_MARGIN - minY;

    var worldClone = world.cloneNode(true);
    worldClone.removeAttribute('id');
    worldClone.querySelectorAll('.resize-handle').forEach(function(el){ el.remove(); }); // edit-mode handles are not part of the diagram
    worldClone.style.transform = 'translate('+shiftX+'px,'+shiftY+'px) scale(1)';
    worldClone.style.width = w + 'px';
    worldClone.style.height = h + 'px';

    var tempWrap = document.createElement('div');
    tempWrap.style.position = 'fixed';
    tempWrap.style.left = '-100000px';
    tempWrap.style.top = '0';
    tempWrap.style.width = w + 'px';
    tempWrap.style.height = h + 'px';
    tempWrap.style.overflow = 'hidden';
    var bg = getComputedStyle(document.documentElement).getPropertyValue('--canvas-bg').trim() || '#ffffff';
    tempWrap.style.background = bg;
    tempWrap.appendChild(worldClone);

    var svgNS = 'http://www.w3.org/2000/svg';
    var svgEl = document.createElementNS(svgNS, 'svg');
    svgEl.setAttribute('width', w);
    svgEl.setAttribute('height', h);
    svgEl.setAttribute('viewBox', '0 0 '+w+' '+h);
    svgEl.style.position = 'absolute';
    svgEl.style.left = '0';
    svgEl.style.top = '0';
    svgEl.style.overflow = 'visible';
    tempWrap.appendChild(svgEl);

    document.body.appendChild(tempWrap);
    svgEl.innerHTML = buildConnectorMarkup(worldClone, tempWrap, 1);

    return { tempWrap:tempWrap, width:w, height:h };
  }

  // Browsers refuse canvases wider/taller than ~16k px or with too many pixels, which made
  // big diagrams export blank: keep 2x sharpness when possible, scale down only as needed.
  function exportScale(w, h){
    return Math.max(0.25, Math.min(2, 16000 / w, 16000 / h, Math.sqrt(1.2e8 / (w * h))));
  }
  function captureSnapshot(){
    if(typeof html2canvas !== 'function'){
      alert("L'export nécessite une connexion internet pour charger la librairie de capture.");
      return Promise.reject(new Error('html2canvas unavailable'));
    }
    var snap = buildExportSnapshot();
    return new Promise(function(resolve, reject){
      requestAnimationFrame(function(){
        html2canvas(snap.tempWrap, { backgroundColor:null, scale:exportScale(snap.width, snap.height), width:snap.width, height:snap.height })
          .then(function(c){ document.body.removeChild(snap.tempWrap); c.cssWidth = snap.width; c.cssHeight = snap.height; resolve(c); })
          .catch(function(err){ document.body.removeChild(snap.tempWrap); reject(err); });
      });
    });
  }

  function exportImage(){
    captureSnapshot().then(function(c){
      c.toBlob(function(blob){ if(blob) saveFile('analyse-descendante.png', blob); }, 'image/png');
    }).catch(function(err){ if(err && err.message !== 'html2canvas unavailable') alert('Export impossible : ' + err.message); });
  }
  function exportPDF(){
    captureSnapshot().then(function(c){
      var jsPDFCtor = window.jspdf && window.jspdf.jsPDF;
      if(!jsPDFCtor){ alert('Export PDF indisponible.'); return; }
      var pageWpt = (c.cssWidth || c.width/2) * 72 / 96;
      var pageHpt = (c.cssHeight || c.height/2) * 72 / 96;
      var orientation = pageWpt >= pageHpt ? 'landscape' : 'portrait';
      var pdf = new jsPDFCtor({ orientation: orientation, unit:'pt', format:[pageWpt, pageHpt] });
      pdf.addImage(c.toDataURL('image/png'), 'PNG', 0, 0, pageWpt, pageHpt);
      saveFile('analyse-descendante.pdf', pdf.output('blob'));
    }).catch(function(err){ if(err && err.message !== 'html2canvas unavailable') alert('Export impossible : ' + err.message); });
  }

  // ---- Theme ----
  function initTheme(){
    var saved = null;
    try{ saved = localStorage.getItem(THEME_KEY); }catch(e){}
    if(saved === 'dark' || saved === 'light') document.documentElement.setAttribute('data-theme', saved);
  }
  function toggleTheme(){
    var cur = document.documentElement.getAttribute('data-theme');
    var isDark = cur ? cur==='dark' : (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    var next = isDark ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try{ localStorage.setItem(THEME_KEY, next); }catch(e){}
  }

  // ---- Event delegation ----
  document.addEventListener('click', function(e){
    var t = e.target.closest('[data-action]');
    if(!t) return;
    var a = t.dataset.action;
    switch(a){
      case 'toggle-sidebar': document.getElementById('app').classList.toggle('sidebar-collapsed'); scheduleLayout(); return;
      case 'toggle-topbar':
        document.getElementById('app').classList.toggle('topbar-collapsed');
        scheduleLayout();
        setTimeout(layoutAndDraw, 260);
        return;
      case 'toggle-theme': toggleTheme(); return;
      case 'toggle-dropdown': {
        var ddId = 'dropdown-' + t.dataset.dropdownTarget;
        var ddMenu = document.getElementById(ddId);
        if(!ddMenu) return;
        var wasHidden = ddMenu.hidden;
        document.querySelectorAll('.dropdown-menu').forEach(function(m){ m.hidden = true; });
        ddMenu.hidden = !wasHidden;
        if(!ddMenu.hidden){
          var btnRect = t.getBoundingClientRect();
          ddMenu.style.top = (btnRect.bottom + 6) + 'px';
          ddMenu.style.left = 'auto';
          ddMenu.style.right = Math.max(8, window.innerWidth - btnRect.right) + 'px';
          if(ddId === 'dropdown-view-options') renderViewOptionsPanel();
        }
        return;
      }
      case 'exit-focus': exitFocus(); return;
      case 'toggle-unit-visible': toggleUnitFilter(t.dataset.uid); return;
      case 'show-all-units': setAllUnitsShown(true); return;
      case 'hide-all-units': setAllUnitsShown(false); return;
      case 'reset-all':
        if(confirm('Tout effacer ? Cette action est irréversible.')) resetAll();
        return;
      case 'export-state': exportStateFile(); return;
      case 'zoom-in': { var r=document.getElementById('canvas-wrap').getBoundingClientRect(); zoomAt(r.width/2, r.height/2, 1.2); return; }
      case 'zoom-out': { var r2=document.getElementById('canvas-wrap').getBoundingClientRect(); zoomAt(r2.width/2, r2.height/2, 1/1.2); return; }
      case 'reset-view': resetView(); return;
      case 'toggle-sidebar-collapse': {
        var cid = t.dataset.uid;
        if(collapsedSidebarSections.has(cid)) collapsedSidebarSections.delete(cid); else collapsedSidebarSections.add(cid);
        renderSidebar();
        return;
      }
      case 'add-unit': addUnit(); return;
      case 'delete-unit':
        if(confirm('Supprimer cette unité et toutes ses fonctions ?')) deleteUnit(t.dataset.uid);
        return;
      case 'unit-color': setUnitColor(t.dataset.uid, PALETTE[+t.dataset.cidx]); return;
      case 'add-func': openAddFuncForm(t.dataset.cid); return;
      case 'toggle-func-visible': {
        var vres = findFunc(t.dataset.fid);
        if(vres){ vres.func.hidden = !vres.func.hidden; saveState(); render(); }
        return;
      }
      case 'edit-func': openEditFuncForm(t.dataset.fid); return;
      case 'delete-func':
        if(confirm('Supprimer cette fonction/procédure ?')) deleteFunction(t.dataset.fid);
        return;
      case 'save-func': saveFuncForm(); return;
      case 'cancel-func': closeFuncForm(); return;
    }
  });

  document.addEventListener('input', function(e){
    var t = e.target;
    if(!t.dataset) return;
    if(t.dataset.action === 'arrow-width-range'){ view.arrowWidth = +t.value; syncArrowWidthInputs(); applyDisplaySettings(); saveViewDebounced(); return; }
    if(t.dataset.action === 'arrow-width-number'){ var awv=parseFloat(t.value); if(!isNaN(awv)){ view.arrowWidth = clampNum(awv,0,10); syncArrowWidthInputs(); applyDisplaySettings(); saveViewDebounced(); } return; }
    if(t.dataset.action === 'text-scale-range'){ view.textScale = +t.value; syncTextScaleInputs(); applyDisplaySettings(); saveViewDebounced(); return; }
    if(t.dataset.action === 'text-scale-number'){ var tsv=parseFloat(t.value); if(!isNaN(tsv)){ view.textScale = clampNum(tsv,0,20); syncTextScaleInputs(); applyDisplaySettings(); saveViewDebounced(); } return; }
    if(t.dataset.action === 'main-name'){ state.main.name = t.value; saveState(); renderCanvas(); return; }
    if(t.dataset.action === 'unit-name'){ var u1=getUnit(t.dataset.uid); if(u1){ u1.name=t.value; saveState(); renderCanvas(); } return; }
    if(t.dataset.action === 'unit-role'){ var u2=getUnit(t.dataset.uid); if(u2){ u2.role=t.value; saveState(); } return; }
    if(t.dataset.action === 'unit-tads'){ var u3=getUnit(t.dataset.uid); if(u3){ u3.tads=t.value; saveState(); } return; }
    if(!funcForm) return;
    if(t.dataset.form === 'name'){ funcForm.name = t.value; return; }
    if(t.dataset.form === 'inputs'){ funcForm.inputs = t.value; return; }
    if(t.dataset.form === 'outputs'){ funcForm.outputs = t.value; return; }
    if(t.dataset.form === 'notes'){ funcForm.notes = t.value; return; }
  });

  document.addEventListener('change', function(e){
    var t = e.target;
    if(!t.dataset) return;
    if(t.dataset.action === 'mode-select'){ setMode(t.value); return; }
    if(t.dataset.action === 'export-select'){
      if(t.value === 'image') exportImage();
      else if(t.value === 'pdf') exportPDF();
      t.selectedIndex = 0;
      return;
    }
    if(t.dataset.action === 'toggle-show-arrows'){ view.showArrows = t.checked; saveViewDebounced(); drawConnectors(); return; }
    if(t.dataset.action === 'toggle-unit-filter'){ toggleUnitFilter(t.dataset.uid); return; }
    if(t.dataset.action === 'toggle-color-arrows'){ view.colorArrows = t.checked; saveViewDebounced(); routeCache.sig = null; drawConnectors(); return; }
    if(t.dataset.action === 'main-call'){
      var id = t.dataset.fid;
      if(t.checked){ if(state.main.calls.indexOf(id)===-1) state.main.calls.push(id); }
      else{ state.main.calls = state.main.calls.filter(function(x){ return x!==id; }); }
      saveState(); renderCanvas();
      return;
    }
    if(t.dataset.action === 'func-call' && funcForm){
      var fid = t.dataset.fid;
      if(t.checked) funcForm.calls.add(fid); else funcForm.calls.delete(fid);
      return;
    }
  });

  document.addEventListener('click', function(e){
    if(!e.target.closest('.dropdown')){
      document.querySelectorAll('.dropdown-menu').forEach(function(m){ m.hidden = true; });
    }
  });

  // Arrow highlight on hover (mouse/pen only — touch has no hover)
  (function(){
    var wrapEl = document.getElementById('canvas-wrap');
    if(!wrapEl || IS_TOUCH_PRIMARY) return;
    wrapEl.addEventListener('pointerover', function(e){
      if(isInteracting) return;
      var el = e.target.closest && e.target.closest('[data-fid]');
      setHoverFid(el ? el.dataset.fid : null);
    });
    wrapEl.addEventListener('pointerleave', function(){ setHoverFid(null); });
  })();

  var importInput = document.getElementById('import-file-input');
  if(importInput){
    importInput.addEventListener('change', function(e){
      var file = e.target.files && e.target.files[0];
      if(file) importStateFile(file);
      e.target.value = '';
    });
  }

  window.addEventListener('resize', debounce(layoutAndDraw, 150));

  if(window.innerWidth <= 900){
    document.getElementById('app').classList.add('sidebar-collapsed');
  }
  syncArrowWidthInputs();
  syncTextScaleInputs();
  applyDisplaySettings();

  document.getElementById('app').classList.toggle('mode-view', view.mode === 'view');
  var modeSelectInit = document.querySelector('.mode-select');
  if(modeSelectInit) modeSelectInit.value = view.mode;

  initTheme();
  if(IS_TOUCH_PRIMARY){ initPanZoomTouch(); } else { initPanZoomDesktop(); }
  var sidebarEl = document.getElementById('sidebar');
  var sidebarHandleEl = document.getElementById('sidebar-resize-handle');
  if(sidebarEl){
    var appliedW = clampSidebarWidth(view.sidebarWidth);
    sidebarEl.style.width = appliedW + 'px';
    if(sidebarHandleEl && window.innerWidth <= 900) sidebarHandleEl.style.left = appliedW + 'px';
  }
  initSidebarResize();
  render();
})();
