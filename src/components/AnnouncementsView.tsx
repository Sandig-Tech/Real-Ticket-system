import { useMemo, useState } from 'react';
import { Pencil, Pin, Plus, Trash2 } from 'lucide-react';
import { Modal } from './Modal';
import { deleteAnnouncement, saveAnnouncement } from '../lib/dataService';
import { ANNOUNCEMENT_PRIORITY_META } from '../lib/format';
import type { Announcement, AnnouncementPriority, Department } from '../types';

interface AnnouncementsViewProps {
  announcements: Announcement[];
  departments: Department[];
  currentUid: string;
  authorName: string;
  isManager: boolean;
  loading: boolean;
  showNewModal: boolean;
  onSetShowNewModal: (open: boolean) => void;
  onRefresh: () => Promise<void>;
  onNotify: (tone: 'success' | 'info' | 'error', text: string) => void;
}

export function AnnouncementsView({
  announcements,
  departments,
  currentUid,
  authorName,
  isManager,
  loading,
  showNewModal,
  onSetShowNewModal,
  onRefresh,
  onNotify,
}: AnnouncementsViewProps) {
  const [deptFilter, setDeptFilter] = useState('all');
  const [editing, setEditing] = useState<Announcement | null>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [departmentId, setDepartmentId] = useState('all');
  const [priority, setPriority] = useState<AnnouncementPriority>('normal');
  const [pinned, setPinned] = useState(false);
  const [saving, setSaving] = useState(false);

  const deptMap = useMemo(() => new Map(departments.map((d) => [d.id, d.name])), [departments]);

  const sorted = useMemo(() => {
    return announcements
      .filter((a) => deptFilter === 'all' || a.departmentId === 'all' || a.departmentId === deptFilter)
      .sort((a, b) => Number(b.pinned) - Number(a.pinned));
  }, [announcements, deptFilter]);

  const resetModal = () => {
    setEditing(null);
    setTitle('');
    setBody('');
    setDepartmentId('all');
    setPriority('normal');
    setPinned(false);
    onSetShowNewModal(false);
  };

  const openEdit = (a: Announcement) => {
    setEditing(a);
    setTitle(a.title);
    setBody(a.body);
    setDepartmentId(a.departmentId || 'all');
    setPriority(a.priority);
    setPinned(a.pinned);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await saveAnnouncement(currentUid, authorName, {
        id: editing?.id,
        title,
        body,
        departmentId,
        priority,
        pinned,
      });
      await onRefresh();
      resetModal();
      onNotify('success', editing ? 'Announcement updated.' : 'Announcement published.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save announcement.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteAnnouncement(id);
      await onRefresh();
      onNotify('info', 'Announcement deleted.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to delete announcement.');
    }
  };

  if (loading) {
    return <div className="h-56 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <select
          value={deptFilter}
          onChange={(e) => setDeptFilter(e.target.value)}
          className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-700"
        >
          <option value="all">All departments</option>
          {departments.map((d) => (
            <option key={d.id} value={d.id}>{d.name}</option>
          ))}
        </select>
      </div>

      {sorted.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center">
          <p className="text-sm font-medium text-slate-800">No announcements posted yet</p>
          <p className="text-xs text-slate-500 mt-1">
            Share workflow updates, deadlines, and team notices in one place.
          </p>
          {isManager ? (
            <button
              type="button"
              onClick={() => onSetShowNewModal(true)}
              className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF]"
            >
              <Plus className="w-3.5 h-3.5" />
              Post announcement
            </button>
          ) : null}
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-200">
          {sorted.map((a) => {
            const pMeta = ANNOUNCEMENT_PRIORITY_META[a.priority];
            const scope =
              !a.departmentId || a.departmentId === 'all'
                ? 'Company-wide'
                : deptMap.get(a.departmentId) || 'Department';
            return (
              <article key={a.id} className="p-6">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      {a.pinned ? (
                        <span className="inline-flex items-center gap-1 font-medium text-slate-700">
                          <Pin className="w-3 h-3" />
                          Pinned
                        </span>
                      ) : null}
                      {a.pinned ? <span aria-hidden="true">·</span> : null}
                      <span className={`font-medium ${pMeta.textClass}`}>{pMeta.label}</span>
                      <span aria-hidden="true">·</span>
                      <span>{scope}</span>
                      <span aria-hidden="true">·</span>
                      <span>Posted by {a.authorName}</span>
                    </div>
                    <h3 className="mt-1.5 text-base font-semibold text-slate-900">{a.title}</h3>
                    <p className="mt-2 text-sm text-slate-700 leading-relaxed whitespace-pre-wrap max-w-3xl">
                      {a.body}
                    </p>
                  </div>
                  {isManager ? (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => openEdit(a)}
                        className="p-1.5 text-slate-400 hover:text-slate-800 rounded hover:bg-slate-100"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(a.id)}
                        className="p-1.5 text-slate-400 hover:text-red-600 rounded hover:bg-red-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {showNewModal || editing ? (
        <Modal
          title={editing ? 'Edit Announcement' : 'Post Announcement'}
          onClose={resetModal}
        >
          <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Title</label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Updated Friday deadline cutoffs"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Message</label>
              <textarea
                rows={5}
                required
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="Write the notice for your team..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Audience</label>
                <select
                  value={departmentId}
                  onChange={(e) => setDepartmentId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="all">Company-wide</option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Priority</label>
                <select
                  value={priority}
                  onChange={(e) => setPriority(e.target.value as AnnouncementPriority)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="normal">General</option>
                  <option value="important">Important</option>
                  <option value="urgent">Urgent</option>
                </select>
              </div>
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={pinned}
                onChange={(e) => setPinned(e.target.checked)}
              />
              Pin this notice to the Dashboard
            </label>
            <div className="pt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={resetModal}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF] disabled:opacity-60"
              >
                {saving ? 'Saving...' : editing ? 'Save Changes' : 'Publish'}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
