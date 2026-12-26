import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api, uploadWithProgress } from '../lib/api';
import { useToast } from '../components/Toast';
import { Icon } from '../components/Icon';
import { ConfirmModal, Empty, ErrorBox, Modal, Spinner, errorMessage } from '../components/ui';

type CharacterImage = { assetId: string; url: string };
type Character = {
  id: string; name: string; description?: string | null; appearance?: string | null; clothing?: string | null;
  visualTraits?: string | null; dominantColors?: string | null; continuityNotes?: string | null;
  assetIds?: string[]; images?: CharacterImage[]; createdAt?: string; updatedAt?: string;
};

const EMPTY_FORM = {
  name: '', description: '', appearance: '', clothing: '', visualTraits: '', dominantColors: '', continuityNotes: '',
  assetIds: [] as string[],
};

export default function Characters() {
  const toast = useToast();
  const [characters, setCharacters] = useState<Character[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Character | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ ...EMPTY_FORM });
  const [uploading, setUploading] = useState(false);
  const [newImages, setNewImages] = useState<CharacterImage[]>([]);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<Character | null>(null);
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const out = await api<{ characters: Character[] }>('/characters');
      setCharacters(out.characters || []);
    } catch (err) { setError(errorMessage(err)); } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  function openCreate() {
    setEditing(null); setForm({ ...EMPTY_FORM }); setNewImages([]); setShowForm(true);
  }
  function openEdit(c: Character) {
    setEditing(c);
    setForm({
      name: c.name || '', description: c.description || '', appearance: c.appearance || '', clothing: c.clothing || '',
      visualTraits: c.visualTraits || '', dominantColors: c.dominantColors || '', continuityNotes: c.continuityNotes || '',
      assetIds: c.assetIds || [],
    });
    setNewImages([]);
    setShowForm(true);
  }

  async function handleImages(files: FileList | null) {
    if (!files || !files.length) return;
    setUploading(true);
    try {
      for (const file of Array.from(files)) {
        const ext = (file.name.split('.').pop() || '').toLowerCase();
        if (!['png', 'jpg', 'jpeg', 'webp'].includes(ext)) {
          toast.error(`Formato não permitido: ${file.name}. Use PNG, JPG, JPEG ou WEBP.`);
          continue;
        }
        if (form.assetIds.length + newImages.length >= 8) {
          toast.error('Cada personagem aceita até 8 imagens de referência.');
          break;
        }
        const out = await uploadWithProgress(file, () => {});
        const a = out.asset;
        if (a?.kind !== 'image') { toast.error(`${file.name}: envie uma imagem.`); continue; }
        setNewImages((prev) => [...prev, { assetId: a.id, url: a.url }]);
        setForm((prev) => ({ ...prev, assetIds: [...prev.assetIds, a.id] }));
      }
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  function removeImage(assetId: string) {
    setForm((prev) => ({ ...prev, assetIds: prev.assetIds.filter((x) => x !== assetId) }));
    setNewImages((prev) => prev.filter((i) => i.assetId !== assetId));
  }

  async function save() {
    if (!form.name.trim()) { toast.error('Informe um nome para o personagem.'); return; }
    setSaving(true);
    try {
      if (editing) {
        await api(`/characters/${editing.id}`, { method: 'PATCH', body: form });
        toast.ok('Personagem atualizado.');
      } else {
        await api('/characters', { method: 'POST', body: form });
        toast.ok('Personagem criado.');
      }
      setShowForm(false);
      await load();
    } catch (err) { toast.error(errorMessage(err)); } finally { setSaving(false); }
  }

  async function confirmDelete() {
    if (!deleting) return;
    setBusy(true);
    try {
      await api(`/characters/${deleting.id}`, { method: 'DELETE' });
      toast.ok('Personagem excluído.');
      setDeleting(null);
      await load();
    } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); }
  }

  const imagesInForm = [
    ...(editing?.images || []).filter((img) => form.assetIds.includes(img.assetId)),
    ...newImages.filter((img) => form.assetIds.includes(img.assetId) && !(editing?.images || []).some((x) => x.assetId === img.assetId)),
  ].filter((img, idx, arr) => arr.findIndex((x) => x.assetId === img.assetId) === idx);

  return (
    <div className="stack">
      <div className="section-head">
        <div>
          <h2>Personagens</h2>
          <p className="muted small">Crie personagens reutilizáveis com imagens de referência e instruções de continuidade. Sua biblioteca é privada: somente você vê seus personagens.</p>
        </div>
        <button className="btn btn-primary" onClick={openCreate}><Icon name="plus" size={16} /> Novo personagem</button>
      </div>

      {error ? <ErrorBox message={error} onRetry={load} /> : null}

      {loading ? (
        <div className="row"><Spinner label="Carregando personagens..." /></div>
      ) : characters.length === 0 ? (
        <Empty icon="users" title="Nenhum personagem criado" action={<button className="btn btn-primary" onClick={openCreate}><Icon name="plus" size={16} /> Criar personagem</button>}>
          Descreva aparência, roupas, cores predominantes e observações de continuidade. Ao selecionar um personagem na geração, as referências e instruções são enviadas ao modelo quando ele suporta esse recurso.
        </Empty>
      ) : (
        <div className="style-grid">
          {characters.map((c) => (
            <div key={c.id} className="card char-card">
              <div style={{ display: 'flex', gap: 10 }}>
                {c.images?.length ? (
                  <img src={c.images[0].url} alt={c.name} style={{ width: 84, height: 84, borderRadius: 12, objectFit: 'cover', flex: 'none' }} />
                ) : (
                  <div className="thumb" style={{ width: 84, height: 84, borderRadius: 12, display: 'grid', placeItems: 'center', flex: 'none' }}><Icon name="user" size={26} /></div>
                )}
                <div style={{ minWidth: 0 }}>
                  <strong style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name}</strong>
                  <div className="tiny muted" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                    {c.description || c.appearance || 'Sem descrição'}
                  </div>
                  <div className="tiny" style={{ color: '#b8a4ff', marginTop: 4 }}>{c.images?.length || 0} imagem(ns) de referência</div>
                </div>
              </div>
              {c.dominantColors ? <div className="tiny muted">Cores: {c.dominantColors}</div> : null}
              {c.clothing ? <div className="tiny muted">Roupas: {c.clothing}</div> : null}
              <div className="row" style={{ gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                <button className="btn btn-sm btn-primary" onClick={() => openEdit(c)}><Icon name="edit" size={13} /> Editar</button>
                <Link className="btn btn-sm" to="/criar"><Icon name="sparkles" size={13} /> Usar na geração</Link>
                <button className="btn btn-sm btn-danger" onClick={() => setDeleting(c)} aria-label="Excluir personagem"><Icon name="trash" size={13} /></button>
              </div>
            </div>
          ))}
        </div>
      )}

      {showForm ? (
        <Modal title={editing ? 'Editar personagem' : 'Novo personagem'} onClose={() => setShowForm(false)}>
          <div className="stack">
            <div className="field">
              <label htmlFor="ch-name">Nome do personagem</label>
              <input id="ch-name" className="input" maxLength={80} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Ex.: Marina, a exploradora" />
            </div>
            <div className="field">
              <label htmlFor="ch-desc">Descrição</label>
              <textarea id="ch-desc" className="textarea" maxLength={600} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Quem é o personagem, personalidade, papel na história..." rows={3} />
            </div>
            <div className="grid grid-2">
              <div className="field">
                <label htmlFor="ch-app">Aparência</label>
                <textarea id="ch-app" className="textarea" maxLength={400} rows={2} value={form.appearance} onChange={(e) => setForm({ ...form, appearance: e.target.value })} placeholder="Ex.: cabelo curto castanho, olhos verdes, rosto..." />
              </div>
              <div className="field">
                <label htmlFor="ch-cloth">Roupas</label>
                <textarea id="ch-cloth" className="textarea" maxLength={400} rows={2} value={form.clothing} onChange={(e) => setForm({ ...form, clothing: e.target.value })} placeholder="Ex.: jaqueta de couro marrom, botas..." />
              </div>
              <div className="field">
                <label htmlFor="ch-traits">Características visuais</label>
                <textarea id="ch-traits" className="textarea" maxLength={400} rows={2} value={form.visualTraits} onChange={(e) => setForm({ ...form, visualTraits: e.target.value })} placeholder="Ex.: cicatriz sob o olho esquerdo, mochila..." />
              </div>
              <div className="field">
                <label htmlFor="ch-colors">Cores predominantes</label>
                <input id="ch-colors" className="input" maxLength={200} value={form.dominantColors} onChange={(e) => setForm({ ...form, dominantColors: e.target.value })} placeholder="Ex.: marrom, verde musgo, dourado" />
              </div>
            </div>
            <div className="field">
              <label htmlFor="ch-cont">Observações de continuidade</label>
              <textarea id="ch-cont" className="textarea" maxLength={400} rows={2} value={form.continuityNotes} onChange={(e) => setForm({ ...form, continuityNotes: e.target.value })} placeholder="Ex.: sempre usar a mesma jaqueta e o mesmo penteado nas cenas" />
            </div>

            <div className="field">
              <label>Imagens de referência (até 8 · PNG, JPG, JPEG, WEBP)</label>
              <div className="row wrap" style={{ gap: 8 }}>
                {imagesInForm.map((img) => (
                  <div key={img.assetId} className="asset-thumb selected" style={{ width: 78, height: 78 }}>
                    <img src={img.url} alt="Referência" />
                    <button className="rm" onClick={() => removeImage(img.assetId)} aria-label="Remover imagem"><Icon name="x" size={12} /></button>
                  </div>
                ))}
                <button
                  type="button"
                  className="asset-thumb"
                  style={{ width: 78, height: 78, borderStyle: 'dashed', display: 'grid', placeItems: 'center', cursor: 'pointer' }}
                  onClick={() => fileInput.current?.click()}
                  disabled={uploading}
                  aria-label="Enviar imagens de referência"
                >
                  {uploading ? <Spinner /> : <Icon name="upload" size={18} style={{ color: '#b29bff' }} />}
                </button>
                <input
                  ref={fileInput}
                  type="file"
                  hidden
                  accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
                  multiple
                  onChange={(e) => handleImages(e.target.files)}
                />
              </div>
              <span className="tiny muted">As imagens são armazenadas com segurança e só podem ser acessadas pela sua conta.</span>
            </div>

            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setShowForm(false)}>Cancelar</button>
              <button className="btn btn-primary" disabled={saving || uploading || !form.name.trim()} onClick={save}>{saving ? <Spinner /> : null} {editing ? 'Salvar alterações' : 'Criar personagem'}</button>
            </div>
          </div>
        </Modal>
      ) : null}

      {deleting ? (
        <ConfirmModal
          title="Excluir personagem"
          message={`Excluir o personagem "${deleting.name}"? As imagens de referência continuam em seus uploads, mas a biblioteca do personagem e suas instruções de continuidade serão removidas.`}
          confirmLabel="Excluir personagem"
          danger
          busy={busy}
          onCancel={() => setDeleting(null)}
          onConfirm={confirmDelete}
        />
      ) : null}
    </div>
  );
}
