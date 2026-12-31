import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowLeft, Check, ChefHat, FileText, KeyRound, Link as LinkIcon, Sparkles, Upload, Video, X } from 'lucide-react';
import { AppSettings, Ingredient, Instruction, Recipe } from '../types';
import { AIRequestError, hasAIKey, importRecipe, ImportResult, ImportSource, isKeyProblem } from '../services/ai';
import { prepareImage } from '../utils/image';
import { parseRecipeText } from '../utils/recipeText';
import { generateSmartRecipeTitle } from '../utils/recipeTitleGenerator';
import Dialog from './Dialog';

interface AIVideoImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaveRecipe: (recipe: Recipe) => void;
  onOpenAISettings: () => void; // Where people add their key
  settings?: AppSettings;
  initialSharedUrl?: string;
}

type Tab = 'url' | 'upload' | 'text';
interface UploadedFile { name: string; size: number; mimeType: string; base64: string }

const MAX_UPLOAD_MB = 20;
const TABS: { id: Tab, label: string, icon: typeof Video }[] = [
  { id: 'url', label: 'Link', icon: LinkIcon },
  { id: 'upload', label: 'Clip or photo', icon: Video },
  { id: 'text', label: 'Text', icon: FileText },
];

// How far the result can be trusted, by what it was copied from
const ORIGINS: Record<NonNullable<ImportResult['basis']>, { label: string, note: string, isCertain: boolean }> = {
  page: { label: "The website's own recipe", note: "Taken over from the page as it is, without AI.", isCertain: true },
  text: { label: 'Checked against the text', note: 'Every line below was looked up in the original text.', isCertain: true },
  video: { label: 'From the video', note: 'AI watched the video, and it can mishear. Compare the amounts with the video before you cook.', isCertain: false },
  photo: { label: 'From the photo', note: 'AI read the photo, and it can misread. Compare the amounts with the photo before you cook.', isCertain: false },
};

const readFile = (file: Blob): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
  reader.onerror = () => reject(new Error("This file can't be opened."));
  reader.readAsDataURL(file);
});

const BOX = 'bg-white dark:bg-black/30 border border-border-thin dark:border-border-dark text-text-main dark:text-white focus:outline-none focus:ring-2 focus:ring-forest-green dark:focus:ring-accent-herb';
const FIELD_LABEL = 'text-[11px] font-bold text-text-secondary block mb-1';

export const AIVideoImportModal: React.FC<AIVideoImportModalProps> = ({ isOpen, onClose, onSaveRecipe, onOpenAISettings, settings, initialSharedUrl = '' }) => {
  const [tab, setTab] = useState<Tab>('url');
  const [url, setUrl] = useState(initialSharedUrl);
  const [file, setFile] = useState<UploadedFile | null>(null);
  const [text, setText] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isSlow, setIsSlow] = useState(false);
  const [problem, setProblem] = useState<{ message: string, needsKey?: boolean, needsClip?: boolean } | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [recipe, setRecipe] = useState<Partial<Recipe> | null>(null); // The result with the person's changes
  const [showSources, setShowSources] = useState(false);
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!initialSharedUrl) return;
    setUrl(initialSharedUrl);
    setTab('url');
    setResult(null);
    setProblem(null);
  }, [initialSharedUrl]);

  if (!isOpen) return null;

  const switchTab = (next: Tab) => {
    setTab(next);
    setProblem(null);
  };

  const chooseFile = async (chosen: File | undefined) => {
    if (!chosen) return;
    setProblem(null);
    const isPhoto = chosen.type.startsWith('image/');
    // Larger files need more memory than the server has
    if (!isPhoto && chosen.size > MAX_UPLOAD_MB * 1024 * 1024) {
      setProblem({ message: `That file is over ${MAX_UPLOAD_MB} MB. Trim the clip to the part with the recipe, or record it at a lower quality.` });
      return;
    }
    try {
      const { blob, mimeType } = isPhoto ? { blob: (await prepareImage(chosen, 2000)).blob, mimeType: 'image/jpeg' } : { blob: chosen, mimeType: chosen.type || 'video/mp4' };
      setFile({ name: chosen.name, size: chosen.size, mimeType, base64: await readFile(blob) });
    } catch (e: any) {
      setProblem({ message: e.message });
    }
  };

  const showResult = (found: ImportResult) => {
    setResult(found);
    setRecipe(structuredClone(found.recipe!));
    setShowSources(found.basis === 'video' || found.basis === 'photo');
  };

  const startImport = async () => {
    setProblem(null);

    // Text with headings needs no AI
    if (tab === 'text') {
      const found = parseRecipeText(text);
      if (found?.ingredients?.length && found.instructions?.length) {
        showResult({ hasRecipe: true, recipe: { ...found, name: found.name || generateSmartRecipeTitle(found) }, basis: 'text', missingDetails: [], leftOut: 0, evidence: {} });
        return;
      }
    }

    const source: ImportSource = tab === 'url' ? { url: url.trim() } : tab === 'upload' ? { mediaBase64: file!.base64, mimeType: file!.mimeType } : { textContent: text };
    const controller = new AbortController();
    request.current = controller;
    setIsLoading(true);
    setIsSlow(false);
    const slowTimer = setTimeout(() => setIsSlow(true), 8000);
    try {
      const found = await importRecipe(source, settings, controller.signal);
      if (found.recipe) showResult(found);
      else setProblem({ message: found.rejectionReason || "There's no recipe in this.", needsClip: found.needsClip });
    } catch (e: any) {
      if (e?.name === 'AbortError') return;
      console.error(e);
      setProblem({ message: e instanceof AIRequestError ? e.message : "That didn't work. Try again.", needsKey: isKeyProblem(e) });
    } finally {
      clearTimeout(slowTimer);
      if (request.current === controller) setIsLoading(false);
    }
  };

  const goBack = () => {
    setResult(null);
    setRecipe(null);
    setProblem(null);
  };

  const close = () => {
    request.current?.abort();
    request.current = null;
    setIsLoading(false);
    goBack();
    setUrl('');
    setFile(null);
    setText('');
    setTab('url');
    onClose();
  };

  const change = (changes: Partial<Recipe>) => setRecipe(current => ({ ...current, ...changes }));
  const changeIngredient = (id: string, changes: Partial<Ingredient>) => change({ ingredients: recipe!.ingredients!.map(ingredient => ingredient.id === id ? { ...ingredient, ...changes } : ingredient) });
  const changeStep = (id: string, text: string) => change({ instructions: recipe!.instructions!.map(step => step.id === id ? { ...step, text } : step) });
  const toNumber = (value: string) => value === '' ? undefined : Math.max(0, Number(value));

  const save = () => {
    const ingredients = (recipe!.ingredients ?? []).filter(ingredient => ingredient.item.trim());
    const instructions = (recipe!.instructions ?? []).filter(step => step.text.trim());
    onSaveRecipe({
      description: '',
      category: 'Entrees',
      ...recipe,
      id: crypto.randomUUID(),
      name: recipe!.name?.trim() || generateSmartRecipeTitle({ ...recipe, ingredients, instructions }),
      tags: recipe!.tags?.length ? recipe!.tags : result!.basis === 'page' ? [] : ['AI-Imported'],
      // The source doesn't say how many it serves: it's one batch, which can still be doubled
      ...(recipe!.servings ? {} : { servings: 1, yieldUnit: 'batch' }),
      ingredients,
      instructions,
      components: [],
      favorite: false,
      archived: false,
      shareToFamily: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    close();
  };

  const canStart = tab === 'url' ? url.trim() : tab === 'upload' ? file : text.trim();
  const slowMessage = tab === 'url' ? 'Still reading. A video can take a minute or two.' : tab === 'upload' ? 'Watching the clip. This can take a minute.' : 'Still reading...';

  const source = (id: string) => {
    const found = result?.evidence[id];
    if (!showSources || !found) return null;
    return <p className="mt-1 text-[11px] leading-snug text-text-secondary">{found.at ? `At ${found.at}: ` : ''}"{found.quote}"</p>;
  };

  return (
    <div className="fixed inset-0 z-[150] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200" onClick={result ? undefined : close}>
      <Dialog
        label="Import a recipe"
        onClose={result ? goBack : close}
        className="bg-white dark:bg-card-dark rounded-t-3xl sm:rounded-3xl w-full max-w-2xl max-h-[92vh] flex flex-col shadow-2xl border border-border-thin dark:border-border-dark overflow-hidden"
        style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
        onClick={e => e.stopPropagation()}
      >
        <div className="p-4 sm:p-6 border-b border-border-thin dark:border-border-dark flex items-center justify-between gap-3 bg-bg-subtle/50 dark:bg-black/20 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-forest-green/10 dark:bg-accent-herb/20 text-forest-green dark:text-accent-herb flex items-center justify-center shrink-0"><Sparkles size={22} /></div>
            <div>
              <h2 className="text-lg sm:text-xl font-bold font-display text-text-main dark:text-white leading-tight">{result ? 'Check the recipe' : 'Import a recipe'}</h2>
              <p className="text-xs text-text-secondary mt-0.5">{result ? 'Change anything that needs it, then save.' : 'From a recipe website, a video, a photo or copied text.'}</p>
            </div>
          </div>
          <button onClick={close} aria-label="Close" className="p-2 text-text-secondary hover:text-text-main dark:hover:text-white rounded-full hover:bg-gray-100 dark:hover:bg-white/10 transition-colors shrink-0"><X size={20} /></button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5 custom-scrollbar">
          {!result || !recipe ? (
            <>
              <div className="flex p-1 bg-gray-100 dark:bg-black/30 rounded-xl gap-1">
                {TABS.map(({ id, label, icon: Icon }) => (
                  <button
                    key={id}
                    onClick={() => switchTab(id)}
                    aria-pressed={tab === id}
                    disabled={isLoading}
                    className={`flex-1 flex items-center justify-center gap-2 py-2.5 px-2 rounded-lg text-xs sm:text-sm font-semibold transition-all ${tab === id ? 'bg-white dark:bg-card-dark text-text-main dark:text-white shadow-sm' : 'text-text-secondary hover:text-text-main dark:hover:text-gray-300'}`}
                  >
                    <Icon size={15} />
                    <span>{label}</span>
                  </button>
                ))}
              </div>

              {tab === 'url' && (
                <div className="space-y-2">
                  <div className="relative">
                    <input
                      type="url"
                      aria-label="Link to the recipe"
                      value={url}
                      onChange={e => setUrl(e.target.value)}
                      placeholder="https://..."
                      className={`w-full px-4 py-3 pr-10 rounded-xl text-sm placeholder:text-text-secondary/60 ${BOX}`}
                      disabled={isLoading}
                    />
                    {url && !isLoading && <button type="button" onClick={() => setUrl('')} aria-label="Clear the link" className="absolute right-3 top-1/2 -translate-y-1/2 text-text-secondary hover:text-text-main dark:hover:text-white p-1 rounded-md"><X size={16} /></button>}
                  </div>
                  <p className="text-xs text-text-secondary leading-relaxed">Recipe websites, YouTube videos and Shorts, and Instagram and TikTok posts with the recipe in the caption.</p>
                </div>
              )}

              {tab === 'upload' && (
                <div className="space-y-3">
                  <label
                    onDragOver={e => { e.preventDefault(); setIsDragging(true); }}
                    onDragLeave={() => setIsDragging(false)}
                    onDrop={e => { e.preventDefault(); setIsDragging(false); chooseFile(e.dataTransfer.files?.[0]); }}
                    className={`cursor-pointer flex flex-col items-center gap-3 border-2 border-dashed rounded-2xl p-6 text-center transition-colors focus-within:ring-2 focus-within:ring-forest-green dark:focus-within:ring-accent-herb ${isDragging || file ? 'border-forest-green dark:border-accent-herb bg-forest-green/5 dark:bg-accent-herb/10' : 'border-border-thin dark:border-border-dark hover:border-forest-green dark:hover:border-accent-herb'}`}
                  >
                    <input type="file" aria-label="Clip or photo" accept="video/*,audio/*,image/*" onChange={e => { chooseFile(e.target.files?.[0]); e.target.value = ''; }} className="sr-only" disabled={isLoading} />
                    <span className="w-12 h-12 rounded-full flex items-center justify-center bg-forest-green/10 dark:bg-accent-herb/20 text-forest-green dark:text-accent-herb">{file ? <Check size={24} /> : <Upload size={24} />}</span>
                    <span>
                      <span className="block text-sm font-bold text-text-main dark:text-white break-all">{file ? file.name : 'Choose a clip or a photo'}</span>
                      <span className="block text-xs text-text-secondary mt-1">{file ? `${(file.size / (1024 * 1024)).toFixed(1)} MB. Tap to pick another.` : `Clips up to ${MAX_UPLOAD_MB} MB, or a photo of a written recipe`}</span>
                    </span>
                  </label>
                  <p className="text-xs text-text-secondary leading-relaxed flex items-start gap-2"><ChefHat size={15} className="text-forest-green dark:text-accent-herb shrink-0 mt-0.5" /> For a Reel or TikTok with the recipe in the video, download it in that app or record your screen, then pick the clip here.</p>
                </div>
              )}

              {tab === 'text' && (
                <textarea
                  aria-label="The recipe's text"
                  value={text}
                  onChange={e => setText(e.target.value)}
                  rows={8}
                  placeholder="Paste a caption, a message or a copied recipe"
                  className={`w-full px-4 py-3 rounded-xl text-sm leading-relaxed placeholder:text-text-secondary/60 ${BOX}`}
                  disabled={isLoading}
                />
              )}

              {!hasAIKey(settings) && !problem && (
                <div className="p-3.5 rounded-xl bg-forest-green/5 dark:bg-accent-herb/10 border border-forest-green/20 dark:border-accent-herb/20 text-xs text-text-main dark:text-gray-200 flex flex-wrap items-center justify-between gap-3">
                  <span className="flex-1 min-w-[200px] leading-relaxed">Most recipe websites work right away. Videos, photos and captions need your own AI key.</span>
                  <button type="button" onClick={onOpenAISettings} className="shrink-0 px-3 py-2 rounded-lg border border-forest-green/40 dark:border-accent-herb/40 font-bold text-forest-green dark:text-accent-herb hover:bg-forest-green/10 dark:hover:bg-accent-herb/10 transition-colors flex items-center gap-1.5"><KeyRound size={14} /> Add a key</button>
                </div>
              )}

              {problem && (
                <div role="alert" className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-red-700 dark:text-red-300 text-sm space-y-3">
                  <p className="flex items-start gap-2.5 leading-relaxed"><AlertCircle size={18} className="shrink-0 mt-0.5" /> {problem.message}</p>
                  {(problem.needsKey || problem.needsClip) && (
                    <div className="flex flex-wrap gap-2">
                      {problem.needsKey && <button type="button" onClick={onOpenAISettings} className="px-3.5 py-2 rounded-lg bg-forest-green dark:bg-accent-herb text-white dark:text-black font-semibold text-xs flex items-center gap-1.5 hover:opacity-90"><KeyRound size={14} /> Open the key in Settings</button>}
                      {problem.needsClip && <button type="button" onClick={() => switchTab('upload')} className="px-3.5 py-2 rounded-lg bg-forest-green dark:bg-accent-herb text-white dark:text-black font-semibold text-xs flex items-center gap-1.5 hover:opacity-90"><Video size={14} /> Upload the clip</button>}
                      {problem.needsClip && <button type="button" onClick={() => switchTab('text')} className="px-3.5 py-2 rounded-lg border border-current font-semibold text-xs flex items-center gap-1.5 hover:bg-red-500/10"><FileText size={14} /> Paste the text</button>}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="space-y-4 animate-in fade-in duration-300">
              <div className={`p-3.5 rounded-xl border text-xs leading-relaxed ${ORIGINS[result.basis!].isCertain ? 'bg-forest-green/5 dark:bg-accent-herb/10 border-forest-green/20 dark:border-accent-herb/20 text-text-main dark:text-gray-200' : 'bg-amber-500/10 border-amber-500/30 text-amber-900 dark:text-amber-200'}`}>
                <p className="font-bold">{ORIGINS[result.basis!].label}{result.detectedSource && result.detectedSource !== 'Website' ? ` (${result.detectedSource})` : ''}</p>
                <p className="mt-0.5">{ORIGINS[result.basis!].note}</p>
                {result.leftOut > 0 && <p className="mt-1">{result.leftOut === 1 ? '1 line was left out, because it is' : `${result.leftOut} lines were left out, because they are`} not in the original.</p>}
              </div>

              {result.missingDetails.length > 0 && (
                <div className="p-3.5 rounded-xl border border-border-thin dark:border-border-dark text-xs text-text-main dark:text-gray-200">
                  <p className="font-bold mb-1">The original doesn't say:</p>
                  <ul className="list-disc list-inside space-y-0.5 text-text-secondary">{result.missingDetails.map(detail => <li key={detail}>{detail}</li>)}</ul>
                  {result.needsClip && <button type="button" onClick={() => { goBack(); switchTab('upload'); }} className="mt-2.5 px-3 py-2 rounded-lg border border-forest-green/40 dark:border-accent-herb/40 font-bold text-forest-green dark:text-accent-herb hover:bg-forest-green/10 dark:hover:bg-accent-herb/10 transition-colors flex items-center gap-1.5"><Video size={14} /> The video has more? Upload the clip</button>}
                </div>
              )}

              <div className="flex gap-3 items-start">
                {recipe.image && <img src={recipe.image} alt="" referrerPolicy="no-referrer" className="w-20 h-20 rounded-xl object-cover shrink-0 border border-border-thin dark:border-border-dark" />}
                <label className="flex-1 min-w-0">
                  <span className={FIELD_LABEL}>Name</span>
                  <input type="text" value={recipe.name || ''} onChange={e => change({ name: e.target.value })} className={`w-full text-base font-bold rounded-xl px-3 py-2 ${BOX}`} />
                </label>
              </div>

              <div className="grid grid-cols-3 gap-2">
                {([['prepTime', 'Prep (min)'], ['cookTime', 'Cook (min)'], ['servings', 'Servings']] as const).map(([field, label]) => (
                  <label key={field}>
                    <span className={FIELD_LABEL}>{field === 'servings' && recipe.yieldUnit && recipe.yieldUnit !== 'servings' ? `Makes (${recipe.yieldUnit})` : label}</span>
                    <input type="number" min="0" inputMode="numeric" value={recipe[field] ?? ''} placeholder="Not given" onChange={e => change({ [field]: toNumber(e.target.value) })} className={`w-full rounded-lg px-2.5 py-2 text-sm placeholder:text-xs placeholder:text-text-secondary/70 ${BOX}`} />
                  </label>
                ))}
              </div>

              <div>
                <div className="flex items-center justify-between gap-3 mb-2">
                  <h3 className="text-xs font-bold uppercase text-text-secondary tracking-wider">Ingredients ({recipe.ingredients?.length || 0})</h3>
                  {Object.keys(result.evidence).length > 0 && <button type="button" onClick={() => setShowSources(!showSources)} aria-pressed={showSources} className="text-xs font-semibold text-forest-green dark:text-accent-herb hover:underline">{showSources ? "Hide the original's words" : "Show the original's words"}</button>}
                </div>
                <div className="space-y-2">
                  {recipe.ingredients?.map(ingredient => (
                    <div key={ingredient.id}>
                      <div className="flex items-center gap-1.5">
                        <input type="number" step="any" min="0" inputMode="decimal" value={ingredient.amount || ''} placeholder="?" aria-label={`Amount of ${ingredient.item}`} onChange={e => changeIngredient(ingredient.id, { amount: toNumber(e.target.value) ?? 0 })} className={`w-16 px-2 py-1.5 text-sm rounded-lg ${BOX}`} />
                        <input type="text" value={ingredient.unit || ''} aria-label={`Unit for ${ingredient.item}`} onChange={e => changeIngredient(ingredient.id, { unit: e.target.value })} className={`w-20 px-2 py-1.5 text-sm rounded-lg ${BOX}`} />
                        <input type="text" dir="auto" value={ingredient.item} aria-label="Ingredient" onChange={e => changeIngredient(ingredient.id, { item: e.target.value })} className={`flex-1 min-w-0 px-2 py-1.5 text-sm rounded-lg ${BOX}`} />
                      </div>
                      {ingredient.notes && <p dir="auto" className="mt-1 text-[11px] leading-snug text-text-secondary">{ingredient.notes}</p>}
                      {source(ingredient.id)}
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <h3 className="text-xs font-bold uppercase text-text-secondary mb-2 tracking-wider">Steps ({recipe.instructions?.length || 0})</h3>
                <div className="space-y-2">
                  {recipe.instructions?.map((step: Instruction, i) => (
                    <div key={step.id} className="flex gap-2 items-start">
                      <span className="font-bold text-sm text-forest-green dark:text-accent-herb shrink-0 mt-1.5 w-5">{i + 1}.</span>
                      <div className="flex-1 min-w-0">
                        <textarea rows={Math.min(8, Math.ceil(step.text.length / 60) + 1)} dir="auto" aria-label={`Step ${i + 1}`} value={step.text} onChange={e => changeStep(step.id, e.target.value)} className={`w-full text-sm rounded-lg px-2 py-1.5 leading-relaxed ${BOX}`} />
                        {source(step.id)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="p-4 sm:p-5 border-t border-border-thin dark:border-border-dark flex items-center justify-end gap-3 bg-bg-subtle/50 dark:bg-black/20 shrink-0">
          {isLoading && isSlow && <p role="status" className="flex-1 text-xs text-text-secondary">{slowMessage}</p>}
          <button type="button" onClick={result ? goBack : close} className="px-4 py-2.5 rounded-xl border border-border-thin dark:border-border-dark hover:bg-gray-100 dark:hover:bg-white/5 text-sm font-semibold text-text-secondary hover:text-text-main dark:hover:text-white transition-colors flex items-center gap-1.5">
            {result ? <><ArrowLeft size={16} /> Back</> : 'Cancel'}
          </button>
          {result ? (
            <button onClick={save} className="px-6 py-2.5 rounded-xl bg-forest-green dark:bg-accent-herb text-white dark:text-black text-sm font-bold shadow-lg hover:opacity-95 transition-all flex items-center gap-2"><Check size={18} /> Save recipe</button>
          ) : (
            <button onClick={startImport} disabled={isLoading || !canStart} className="px-6 py-2.5 rounded-xl bg-forest-green dark:bg-accent-herb text-white dark:text-black text-sm font-bold shadow-lg hover:opacity-95 transition-all flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed">
              {isLoading ? <><span className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" /> Reading...</> : 'Get the recipe'}
            </button>
          )}
        </div>
      </Dialog>
    </div>
  );
};

export default AIVideoImportModal;
