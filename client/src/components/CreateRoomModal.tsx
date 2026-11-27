import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, errorText } from '../api';
import { useStore } from '../store';
import { Modal } from './ui';

export function CreateRoomModal({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<'public' | 'private'>('public');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { id } = await api.post<{ id: number }>('/rooms', { name, description, visibility });
      await useStore.getState().loadChats();
      onClose();
      navigate(`/chat/${id}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Create room" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label>
          Room name
          <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={64} autoFocus />
        </label>
        <label>
          Description
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1000} rows={3} />
        </label>
        <fieldset className="radio-row">
          <legend>Visibility</legend>
          <label>
            <input type="radio" checked={visibility === 'public'} onChange={() => setVisibility('public')} /> Public — listed in
            the catalog, anyone can join
          </label>
          <label>
            <input type="radio" checked={visibility === 'private'} onChange={() => setVisibility('private')} /> Private — by
            invitation only
          </label>
        </fieldset>
        {error && <div className="error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy}>
            Create
          </button>
        </div>
      </form>
    </Modal>
  );
}
