import { useMemo, useState } from 'react';
import { ExternalLink, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { Modal } from './Modal';
import { deleteResource, saveResource } from '../lib/dataService';
import { RESOURCE_CATEGORY_LABEL } from '../lib/format';
import type { Department, ResourceCategory, ResourceItem } from '../types';

interface ResourcesViewProps {
  resources: ResourceItem[];
  departments: Department[];
  currentUid: string;
  isManager: boolean;
  loading: boolean;
  showNewModal: boolean;
  onSetShowNewModal: (open: boolean) => void;
  onRefresh: () => Promise<void>;
  onNotify: (tone: 'success' | 'info' | 'error', text: string) => void;
}

export function ResourcesView({
  resources,
  departments,
  currentUid,
  isManager,
  loading,
  showNewModal,
  onSetShowNewModal,
  onRefresh,
  onNotify,
}: ResourcesViewProps) {
  const [catFilter, setCatFilter] = useState<'all' | ResourceCategory>('all');
  const [searchText, setSearchText] = useState('');

  const [editing, setEditing] = useState<ResourceItem | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [url, setUrl] = useState('https://');
  const [category, setCategory] = useState<ResourceCategory>('guide');
  const [departmentId, setDepartmentId] = useState('all');
  const [saving, setSaving] = useState(false);

  const deptMap = useMemo(() => new Map(departments.map((d) => [d.id, d.name])), [departments]);

  const filtered = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return resources.filter((r) => {
      if (catFilter !== 'all' && r.category !== catFilter) return false;
      if (q && !`${r.title} ${r.description}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [resources, catFilter, searchText]);

  const resetModal = () => {
    setEditing(null);
    setTitle('');
    setDescription('');
    setUrl('https://');
    setCategory('guide');
    setDepartmentId('all');
    onSetShowNewModal(false);
  };

  const openEdit = (r: ResourceItem) => {
    setEditing(r);
    setTitle(r.title);
    setDescription(r.description);
    setUrl(r.url);
    setCategory(r.category);
    setDepartmentId(r.departmentId || 'all');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await saveResource(currentUid, {
        id: editing?.id,
        title,
        description,
        url,
        category,
        departmentId,
      });
      await onRefresh();
      resetModal();
      onNotify('success', editing ? 'Resource updated.' : 'Resource added.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save resource.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteResource(id);
      await onRefresh();
      onNotify('info', 'Resource deleted.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to delete resource.');
    }
  };

  if (loading) {
    return <div className="h-56 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg overflow-x-auto max-w-full">
          {(['all', 'guide', 'template', 'tool', 'policy'] as const).map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setCatFilter(c)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                catFilter === c ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {c === 'all' ? 'All' : RESOURCE_CATEGORY_LABEL[c]}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-auto">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Search resources..."
            className="pl-9 pr-3 py-2 text-xs bg-white border border-slate-200 rounded-lg w-full sm:w-56 focus:border-[#1D4ED8] focus:outline-none"
          />
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center">
          <p className="text-sm font-medium text-slate-800">No resources available yet</p>
          <p className="text-xs text-slate-500 mt-1">
            Add company SOPs, templates, tools, and policy links for quick team access.
          </p>
          {isManager ? (
            <button
              type="button"
              onClick={() => onSetShowNewModal(true)}
              className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-lg hover:bg-[#1E40AF]"
            >
              <Plus className="w-3.5 h-3.5" />
              Add resource
            </button>
          ) : null}
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
          {filtered.map((r) => {
            const scope =
              !r.departmentId || r.departmentId === 'all'
                ? 'All teams'
                : deptMap.get(r.departmentId) || 'Department';
            return (
              <div key={r.id} className="px-6 py-4 flex items-start justify-between gap-4 hover:bg-slate-50/70 transition-colors">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span className="font-medium text-slate-700">{RESOURCE_CATEGORY_LABEL[r.category]}</span>
                    <span aria-hidden="true">·</span>
                    <span>{scope}</span>
                  </div>
                  <a
                    href={r.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-1 inline-flex items-center gap-1.5 text-sm font-semibold text-slate-900 hover:text-[#1D4ED8]"
                  >
                    <span>{r.title}</span>
                    <ExternalLink className="w-3.5 h-3.5 text-slate-400" />
                  </a>
                  {r.description ? (
                    <p className="mt-1 text-xs text-slate-600 max-w-2xl">{r.description}</p>
                  ) : null}
                </div>
                {isManager ? (
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => openEdit(r)}
                      className="p-1.5 text-slate-400 hover:text-slate-800 rounded hover:bg-slate-100"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(r.id)}
                      className="p-1.5 text-slate-400 hover:text-red-600 rounded hover:bg-red-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {showNewModal || editing ? (
        <Modal title={editing ? 'Edit Resource' : 'Add Resource'} onClose={resetModal}>
          <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Title</label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., QA Review Checklist"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">URL</label>
              <input
                type="url"
                required
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Description</label>
              <textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Short summary of when to use this resource..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as ResourceCategory)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="guide">Guide</option>
                  <option value="template">Template</option>
                  <option value="tool">Tool</option>
                  <option value="policy">Policy</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Department</label>
                <select
                  value={departmentId}
                  onChange={(e) => setDepartmentId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="all">All teams</option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
              </div>
            </div>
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
                {saving ? 'Saving...' : 'Save Resource'}
              </button>
            </div>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
