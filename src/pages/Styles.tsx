import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../lib/api';
import { useAuth } from '../state/AuthContext';
import { Icon } from '../components/Icon';
import { Empty, ErrorBox, Spinner, errorMessage } from '../components/ui';

type StylePreset = {
  id: string; name: string; category: string; description?: string | null;
  promptHint?: string | null; imageUrl?: string | null; isHome?: boolean;
};

export default function Styles() {
  const { user } = useAuth();
  const [styles, setStyles] = useState<StylePreset[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [category, setCategory] = useState('');
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<StylePreset | null>(null);

  async function load() {
    setLoading(true); setError('');
    try {
      const out = await api<{ styles: StylePreset[]; categories?: string[] }>('/styles');
      setStyles(out.styles || []);
      setCategories(out.categories || Array.from(new Set((out.styles || []).map((s) => s.category))));
    } catch (err) { setError(errorMessage(err)); } finally { setLoading(false); }
  }
  useEffect(() => { load(); }, []);

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    return styles.filter((s) => (!category || s.category === category)
      && (!term || s.name.toLowerCase().includes(term) || (s.description || '').toLowerCase().includes(term) || (s.promptHint || '').toLowerCase().includes(term)));
  }, [styles, category, q]);

  const grouped = useMemo(() => {
    const map = new Map<string, StylePreset[]>();
    for (const s of filtered) {
      const arr = map.get(s.category) || [];
      arr.push(s);
      map.set(s.category, arr);
    }
    return Array.from(map.entries());
  }, [filtered]);

  return (
    <div className="stack">
      <div className="section-head">
        <div>
          <h2>Explorar estilos</h2>
          <p className="muted small">Biblioteca de estilos visuais da VisionAI. Cada estilo não é apenas um filtro visual: ele é convertido em instruções reais enviadas ao modelo de vídeo.</p>
        </div>
        {user ? <Link to="/criar" className="btn btn-primary"><Icon name="sparkles" size={16} /> Criar vídeo</Link> : <Link to="/cadastro" className="btn btn-primary">Criar conta grátis</Link>}
      </div>

      <div className="card">
        <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div className="field grow" style={{ minWidth: 220 }}>
            <label htmlFor="q">Buscar estilo</label>
            <input id="q" className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ex.: cinematográfico, voxel, cyberpunk..." />
          </div>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <button className={`chip${!category ? ' active' : ''}`} onClick={() => setCategory('')}>Todos ({styles.length})</button>
            {categories.map((c) => (
              <button key={c} className={`chip${category === c ? ' active' : ''}`} onClick={() => setCategory(c)}>
                {c} ({styles.filter((s) => s.category === c).length})
              </button>
            ))}
          </div>
        </div>
      </div>

      {error ? <ErrorBox message={error} onRetry={load} /> : null}
      {loading ? <div className="row"><Spinner label="Carregando biblioteca de estilos..." /></div> : null}

      {!loading && filtered.length === 0 ? (
        <Empty icon="palette" title="Nenhum estilo encontrado" action={<button className="btn" onClick={() => { setQ(''); setCategory(''); }}>Limpar busca</button>}>
          Tente outro termo ou selecione outra categoria.
        </Empty>
      ) : null}

      {grouped.map(([cat, list]) => (
        <div key={cat} className="stack">
          <div className="section-head" style={{ marginBottom: 0 }}>
            <div>
              <h3>{cat}</h3>
              <p className="tiny muted">{list.length} estilo{list.length === 1 ? '' : 's'} nesta categoria</p>
            </div>
          </div>
          <div className="style-grid">
            {list.map((s) => (
              <div key={s.id} className="style-card" onClick={() => setSelected(s)} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') setSelected(s); }}>
                <img className="thumb" src={`/api/styles/${encodeURIComponent(s.id)}/art.svg`} alt={s.name} loading="lazy" />
                <div className="meta">
                  <div className="name">{s.name}</div>
                  <div className="tiny muted" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{s.description || s.category}</div>
                  <div className="row" style={{ gap: 6, marginTop: 8 }}>
                    <Link
                      to={`/texto-para-video?style=${encodeURIComponent(s.id)}`}
                      className="btn btn-sm btn-primary grow"
                      onClick={(e) => e.stopPropagation()}
                    >
                      Usar estilo
                    </Link>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}

      {selected ? (
        <div className="modal-backdrop" onClick={() => setSelected(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 560 }}>
            <div className="row between">
              <h3>{selected.name}</h3>
              <button className="btn btn-ghost btn-sm" onClick={() => setSelected(null)} aria-label="Fechar"><Icon name="x" size={16} /></button>
            </div>
            <img src={`/api/styles/${encodeURIComponent(selected.id)}/art.svg`} alt={selected.name} style={{ width: '100%', borderRadius: 12, marginTop: 8, maxHeight: 240, objectFit: 'cover' }} />
            <div className="stack" style={{ marginTop: 12 }}>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <span className="badge purple">{selected.category}</span>
                <span className="badge">ID: {selected.id}</span>
              </div>
              <p className="small">{selected.description}</p>
              {selected.promptHint ? (
                <div className="alert info small">
                  <div>
                    <div className="alert-title">Prompt auxiliar enviado ao modelo</div>
                    {selected.promptHint}
                  </div>
                </div>
              ) : null}
              <div className="row">
                <Link to={`/texto-para-video?style=${encodeURIComponent(selected.id)}`} className="btn btn-primary grow"><Icon name="sparkles" size={16} /> Criar com este estilo</Link>
                <Link to={`/imagem-para-video?style=${encodeURIComponent(selected.id)}`} className="btn grow">Imagem para vídeo</Link>
              </div>
              {!user ? <p className="tiny muted">Entre ou crie uma conta para gerar vídeos com este estilo.</p> : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
