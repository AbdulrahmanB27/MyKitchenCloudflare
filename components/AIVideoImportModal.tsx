import React, { useState, useEffect } from 'react';
import { 
  X, 
  Upload, 
  Link as LinkIcon, 
  FileText, 
  Check, 
  AlertCircle, 
  Video, 
  ChefHat, 
  ArrowRight,
  ArrowLeft,
  Clock,
  Users,
  Sparkles
} from 'lucide-react';
import { Recipe, AppSettings } from '../types';
import { extractRecipeFromSocialVideo, VideoExtractionResult } from '../services/ai';
import { checkAIQuota } from '../services/aiQuota';
import Dialog from './Dialog';
import { generateSmartRecipeTitle, isGenericRecipeTitle } from '../utils/recipeTitleGenerator';

interface AIVideoImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaveRecipe: (recipe: Recipe) => void;
  settings?: AppSettings;
  initialUrl?: string;
  initialSharedUrl?: string;
  showToast: (msg: string, type?: 'success' | 'error') => void;
}

const MAX_UPLOAD_MB = 20;

export const AIVideoImportModal: React.FC<AIVideoImportModalProps> = ({
  isOpen,
  onClose,
  onSaveRecipe,
  settings,
  initialUrl = '',
  initialSharedUrl = '',
  showToast,
}) => {
  const effectiveInitial = initialUrl || initialSharedUrl || '';
  const [tab, setTab] = useState<'url' | 'upload'>('url');
  const [videoUrl, setVideoUrl] = useState(effectiveInitial);
  const [fileBase64, setFileBase64] = useState<string | null>(null);
  const [fileMime, setFileMime] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [fileSize, setFileSize] = useState<string | null>(null);
  const [textContent, setTextContent] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  
  const [isLoading, setIsLoading] = useState(false);
  const [loadingStep, setLoadingStep] = useState('Analyzing video content...');
  const [error, setError] = useState<string | null>(null);
  const [isVideoBlocked, setIsVideoBlocked] = useState(false);
  const [extractedResult, setExtractedResult] = useState<VideoExtractionResult | null>(null);
  const [editableRecipe, setEditableRecipe] = useState<Partial<Recipe> | null>(null);

  const quota = checkAIQuota('video', settings);

  useEffect(() => {
    const target = initialUrl || initialSharedUrl || '';
    if (target) {
      setVideoUrl(target);
      setTab('url');
    }
  }, [initialUrl, initialSharedUrl]);

  if (!isOpen) return null;

  const processSelectedFile = (file: File) => {
    // Larger files need more memory than the server has
    if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
      setError(`That file is over ${MAX_UPLOAD_MB} MB. Trim the clip to the part with the recipe, or record it at a lower quality.`);
      return;
    }

    setFileName(file.name);
    setFileMime(file.type || 'video/mp4');
    setFileSize((file.size / (1024 * 1024)).toFixed(1) + ' MB');

    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      const base64 = result.split(',')[1];
      setFileBase64(base64);
      setError(null);
      setIsVideoBlocked(false);
    };
    reader.readAsDataURL(file);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) processSelectedFile(file);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      setTab('upload');
      processSelectedFile(file);
      showToast('Video clip loaded! Tap "Extract Recipe with AI" below.', 'success');
    }
  };

  const handleStartExtraction = async () => {
    setError(null);
    setIsVideoBlocked(false);
    setIsLoading(true);

    if (tab === 'url') {
      setLoadingStep('Checking recipe cache...');
    } else {
      setLoadingStep('Preparing video frames & audio stream...');
    }

    try {
      const stepTimer1 = setTimeout(() => {
        setLoadingStep(tab === 'url' ? 'Reading post information...' : 'Watching video frames for ingredients...');
      }, 1200);

      const stepTimer2 = setTimeout(() => {
        setLoadingStep(tab === 'url' ? 'Analyzing recipe with Gemini video intelligence...' : 'Transcribing audio speech...');
      }, 3000);

      const stepTimer3 = setTimeout(() => {
        setLoadingStep('Extracting ingredients & preparation steps...');
      }, 6000);

      const stepTimer4 = setTimeout(() => {
        setLoadingStep('Building recipe structure...');
      }, 9000);

      const res = await extractRecipeFromSocialVideo(
        {
          url: tab === 'url' ? videoUrl.trim() : undefined,
          mediaBase64: tab === 'upload' ? (fileBase64 || undefined) : undefined,
          mimeType: tab === 'upload' ? (fileMime || undefined) : undefined,
        },
        settings
      );

      clearTimeout(stepTimer1);
      clearTimeout(stepTimer2);
      clearTimeout(stepTimer3);
      clearTimeout(stepTimer4);

      if (res.videoStreamBlocked) {
        setIsVideoBlocked(true);
        setError(res.rejectionReason || 'The social platform blocked direct video streaming. Please upload the video or a screen recording in the "Upload Clip" tab so the AI can watch the video frames and transcribe the audio.');
        return;
      }

      if (res.hasRecipe === false || !res.recipe) {
        setError(res.rejectionReason || 'No culinary recipe was detected in this link/media. The AI found no recipe ingredients or cooking steps. Try uploading the video clip directly or pasting the caption.');
        return;
      }

      const normalizedIngredients = (res.recipe?.ingredients || []).map((ing: any, idx: number) => {
        const item = String(ing.item || ing.name || '').trim();
        const rawAmt = ing.amount !== undefined && ing.amount !== null ? ing.amount : ing.quantity;
        let amount = typeof rawAmt === 'number' && !isNaN(rawAmt) ? rawAmt : Number(rawAmt) || 0;
        let unit = String(ing.unit || '').trim();
        if (['unit', 'units', 'none', 'null', 'undefined', 'n/a'].includes(unit.toLowerCase())) {
          unit = '';
        }
        return {
          ...ing,
          id: ing.id || `ing-${Date.now()}-${idx}`,
          item,
          name: item,
          amount,
          quantity: amount,
          unit,
          original: ing.original || `${amount > 0 ? amount : ''} ${unit} ${item}`.replace(/\s+/g, ' ').trim(),
        };
      });

      let recipeTitle = res.recipe?.name?.trim() || res.title?.trim() || '';
      if (!recipeTitle || isGenericRecipeTitle(recipeTitle)) {
        recipeTitle = generateSmartRecipeTitle({
          title: recipeTitle,
          externalTitle: res.title || (tab === 'url' ? videoUrl : undefined),
          ingredients: normalizedIngredients,
          cookware: res.recipe?.cookware,
          tags: res.recipe?.tags,
          category: res.recipe?.category,
          instructions: res.recipe?.instructions,
        });
      }

      const recipeWithTitle = res.recipe ? {
        ...res.recipe,
        name: recipeTitle,
        ingredients: normalizedIngredients,
      } : undefined;

      const normalizedRes: VideoExtractionResult = {
        ...res,
        title: recipeTitle,
        recipe: recipeWithTitle,
        missingDetails: Array.isArray(res.missingDetails)
          ? res.missingDetails.map(String).filter(Boolean)
          : typeof res.missingDetails === 'string' && (res.missingDetails as string).trim()
          ? [(res.missingDetails as string).trim()]
          : [],
      };
      setExtractedResult(normalizedRes);
      if (recipeWithTitle) {
        setEditableRecipe(JSON.parse(JSON.stringify(recipeWithTitle)));
      }

      if (res.cached) {
        showToast('Recipe found instantly in cache!', 'success');
      } else {
        showToast('Recipe extracted successfully! Review details below.', 'success');
      }
    } catch (err: any) {
      console.error(err);
      let msg = err.message || '';
      if (msg.includes('Failed to fetch') || msg.includes('NetworkError') || msg.includes('Load failed')) {
        msg = 'Connection error: Unable to reach the AI extraction service. Please check your internet connection, or try switching to the "Upload Clip" tab to upload the video directly.';
      }
      setError(msg || 'Failed to extract recipe. Please verify the URL or try uploading the video clip.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleCancel = () => {
    if (extractedResult) {
      // Go back to the AI import screen instead of exiting out
      setExtractedResult(null);
      setEditableRecipe(null);
      setError(null);
    } else {
      onClose();
    }
  };

  const handleConfirmSave = () => {
    const recipeData = editableRecipe || extractedResult?.recipe;
    if (!recipeData) return;

    const finalIngredients = (recipeData.ingredients || []).map((ing: any, idx: number) => {
      const item = String(ing.item || ing.name || '').trim();
      const rawAmt = ing.amount !== undefined && ing.amount !== null ? ing.amount : ing.quantity;
      const amount = typeof rawAmt === 'number' && !isNaN(rawAmt) ? rawAmt : Number(rawAmt) || 0;
      let unit = String(ing.unit || '').trim();
      if (['unit', 'units', 'none', 'null', 'undefined', 'n/a'].includes(unit.toLowerCase())) {
        unit = '';
      }
      return {
        ...ing,
        id: ing.id || `ing-${Date.now()}-${idx}`,
        item,
        name: item,
        amount,
        quantity: amount,
        unit,
      };
    }).filter((ing: any) => Boolean(ing.item));

    const finalName = (recipeData.name && !isGenericRecipeTitle(recipeData.name))
      ? recipeData.name.trim()
      : generateSmartRecipeTitle({
          title: recipeData.name,
          externalTitle: extractedResult?.title,
          ingredients: finalIngredients,
          cookware: recipeData.cookware,
          tags: recipeData.tags,
          category: recipeData.category,
          instructions: recipeData.instructions,
        });

    const effectiveImage = editableRecipe?.image || extractedResult?.recipe?.image || extractedResult?.thumbnailUrl || extractedResult?.image || undefined;

    const rawCat = String(recipeData.category || ((recipeData as any).categories && (recipeData as any).categories[0]) || 'Entrees');
    const validCategory = ['Entrees', 'Sides', 'Desserts'].includes(rawCat) ? rawCat : 'Entrees';

    const newRecipe: Recipe = {
      id: `recipe-${Date.now()}`,
      name: finalName,
      description: recipeData.description || '',
      image: effectiveImage,
      prepTime: recipeData.prepTime !== undefined ? Number(recipeData.prepTime) : 15,
      cookTime: recipeData.cookTime !== undefined ? Number(recipeData.cookTime) : 20,
      servings: recipeData.servings !== undefined ? Number(recipeData.servings) : 4,
      yieldUnit: recipeData.yieldUnit || 'servings',
      category: validCategory as any,
      tags: recipeData.tags && recipeData.tags.length > 0 ? recipeData.tags : ['AI-Imported'],
      ingredients: finalIngredients,
      instructions: (recipeData.instructions || []).map((ins: any, idx: number) => (
        typeof ins === 'string'
          ? { id: `step-${Date.now()}-${idx}`, text: ins }
          : { ...ins, id: ins.id || `step-${Date.now()}-${idx}`, text: ins.text || ins.instruction || '' }
      )),
      components: [],
      cookware: recipeData.cookware || [],
      storageNotes: recipeData.storageNotes || '',
      favorite: false,
      archived: false,
      shareToFamily: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      source: recipeData.source || { name: extractedResult?.detectedSource || 'Imported Recipe', url: videoUrl },
      video: recipeData.video,
    };

    onSaveRecipe(newRecipe);
    showToast(`Saved "${newRecipe.name}" to your recipes!`, 'success');
    onClose();
  };

  return (
    <div 
      className="fixed inset-0 z-[150] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200"
      onClick={handleCancel}
    >
      <Dialog
        label="Import a recipe"
        onClose={handleCancel}
        className="bg-white dark:bg-card-dark rounded-t-3xl sm:rounded-3xl w-full max-w-2xl max-h-[92vh] flex flex-col shadow-2xl border border-border-thin dark:border-border-dark overflow-hidden transition-all"
        style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="p-4 sm:p-6 border-b border-border-thin dark:border-border-dark flex items-center justify-between bg-bg-subtle/50 dark:bg-black/20 shrink-0">
          <div className="flex items-center gap-3">
            {extractedResult ? (
              <button
                type="button"
                onClick={handleCancel}
                className="w-10 h-10 rounded-xl bg-forest-green/10 dark:bg-accent-herb/20 text-forest-green dark:text-accent-herb hover:bg-forest-green/20 dark:hover:bg-accent-herb/30 flex items-center justify-center shrink-0 transition-colors"
                title="Back to AI Import screen"
              >
                <ArrowLeft size={20} />
              </button>
            ) : (
              <div className="w-10 h-10 rounded-xl bg-forest-green/10 dark:bg-accent-herb/20 text-forest-green dark:text-accent-herb flex items-center justify-center shrink-0">
                <Sparkles size={22} />
              </div>
            )}
            <div>
              <h2 className="text-lg sm:text-xl font-bold font-display text-text-main dark:text-white leading-tight">
                {extractedResult ? "Review & Customize Recipe" : "Import Recipe from Website or Video"}
              </h2>
              <p className="text-xs text-text-secondary mt-0.5">
                {extractedResult 
                  ? "Adjust title, ingredients, or cooking steps before saving" 
                  : "Paste any recipe website link, YouTube Short, Instagram Reel, or TikTok"}
              </p>
            </div>
          </div>
          <button 
            onClick={extractedResult ? handleCancel : onClose}
            className="p-2 text-text-secondary hover:text-text-main dark:hover:text-white rounded-full hover:bg-gray-100 dark:hover:bg-white/10 transition-colors shrink-0"
            title={extractedResult ? "Back to AI Import screen" : "Close"}
          >
            <X size={20} />
          </button>
        </div>

        {/* Content Area */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5 custom-scrollbar">
          {!extractedResult ? (
            <>
              {/* Access Status Row */}
              {(quota.isBYOK || quota.remaining !== Infinity) && <div className="flex items-center justify-between py-2 px-3.5 rounded-xl bg-forest-green/5 dark:bg-accent-herb/10 border border-forest-green/20 dark:border-accent-herb/20 text-xs">
                <div className="flex items-center gap-2 text-text-main dark:text-gray-200">
                  <ChefHat size={15} className="text-forest-green dark:text-accent-herb shrink-0" />
                  <span>
                    {quota.isBYOK ? (
                      <strong className="text-forest-green dark:text-accent-herb">Unlimited Access (Custom Key)</strong>
                    ) : (
                      <>
                        Free Daily Quota: <strong>{quota.remaining} of {quota.max}</strong> remaining
                      </>
                    )}
                  </span>
                </div>
                {quota.remaining !== Infinity && !quota.isBYOK && (
                  <span className="text-[11px] text-text-secondary opacity-75">Resets daily</span>
                )}
              </div>}

              {/* Mode Tabs */}
              <div className="flex p-1 bg-gray-100 dark:bg-black/30 rounded-xl gap-1">
                <button
                  onClick={() => setTab('url')}
                  className={`flex-1 flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg text-xs sm:text-sm font-semibold transition-all ${
                    tab === 'url'
                      ? 'bg-white dark:bg-card-dark text-text-main dark:text-white shadow-sm'
                      : 'text-text-secondary hover:text-text-main dark:hover:text-gray-300'
                  }`}
                >
                  <LinkIcon size={15} />
                  <span>Website or Video Link</span>
                </button>
                <button
                  onClick={() => setTab('upload')}
                  className={`flex-1 flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg text-xs sm:text-sm font-semibold transition-all ${
                    tab === 'upload'
                      ? 'bg-white dark:bg-card-dark text-text-main dark:text-white shadow-sm'
                      : 'text-text-secondary hover:text-text-main dark:hover:text-gray-300'
                  }`}
                >
                  <Video size={15} />
                  <span>Upload Clip / Photo</span>
                </button>
              </div>

              {/* Tab 1: URL Input */}
              {tab === 'url' && (
                <div className="space-y-3">
                  <label className="block text-xs font-bold uppercase text-text-secondary tracking-wider">
                    Recipe Website or Social Video URL
                  </label>

                  <div className="relative">
                    <input
                      type="url"
                      aria-label="Recipe website or video link"
                      value={videoUrl}
                      onChange={e => setVideoUrl(e.target.value)}
                      placeholder="https://www.allrecipes.com/... or YouTube, Instagram Reel, TikTok link"
                      className="w-full px-4 py-3 sm:py-3.5 pr-10 rounded-xl border border-border-thin dark:border-border-dark bg-bg-subtle dark:bg-black/20 text-text-main dark:text-white focus:outline-none focus:ring-2 focus:ring-forest-green dark:focus:ring-accent-herb text-sm placeholder:text-text-secondary/60"
                      disabled={isLoading}
                    />
                    {videoUrl && (
                      <button
                        type="button"
                        onClick={() => setVideoUrl('')}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-text-secondary hover:text-text-main dark:hover:text-white p-1 rounded-md"
                        title="Clear URL"
                      >
                        <X size={16} />
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px] text-text-secondary">
                    <span className="font-semibold text-text-main dark:text-gray-300 mr-1">Supports:</span>
                    <span className="px-2 py-0.5 rounded-md bg-bg-subtle dark:bg-white/5 border border-border-thin dark:border-border-dark">Any Recipe Website / Blog</span>
                    <span className="px-2 py-0.5 rounded-md bg-bg-subtle dark:bg-white/5 border border-border-thin dark:border-border-dark">YouTube & Shorts</span>
                    <span className="px-2 py-0.5 rounded-md bg-bg-subtle dark:bg-white/5 border border-border-thin dark:border-border-dark">Instagram Reels</span>
                    <span className="px-2 py-0.5 rounded-md bg-bg-subtle dark:bg-white/5 border border-border-thin dark:border-border-dark">TikTok</span>
                  </div>
                </div>
              )}

              {/* Tab 2: Upload Clip */}
              {tab === 'upload' && (
                <div className="space-y-3">
                  <div 
                    onDragOver={handleDragOver}
                    onDragLeave={handleDragLeave}
                    onDrop={handleDrop}
                    className={`border-2 border-dashed rounded-2xl p-6 text-center transition-all ${
                      isDragging
                        ? 'border-forest-green dark:border-accent-herb bg-forest-green/15 dark:bg-accent-herb/20 scale-[0.99]'
                        : fileBase64 
                          ? 'border-forest-green/60 dark:border-accent-herb/60 bg-forest-green/5 dark:bg-accent-herb/5' 
                          : 'border-border-thin dark:border-border-dark hover:border-forest-green dark:hover:border-accent-herb'
                    }`}
                  >
                    <input
                      type="file"
                      id="video-upload-input"
                      accept="video/*,audio/*,image/*"
                      onChange={handleFileChange}
                      className="hidden"
                      disabled={isLoading}
                    />
                    <label htmlFor="video-upload-input" className="cursor-pointer flex flex-col items-center gap-3">
                      <div className={`w-12 h-12 rounded-full flex items-center justify-center transition-colors ${
                        fileBase64
                          ? 'bg-forest-green dark:bg-accent-herb text-white dark:text-black'
                          : 'bg-forest-green/10 dark:bg-accent-herb/20 text-forest-green dark:text-accent-herb'
                      }`}>
                        {fileBase64 ? <Check size={24} /> : <Upload size={24} />}
                      </div>
                      <div>
                        <p className="text-sm font-bold text-text-main dark:text-white">
                          {isDragging 
                            ? "Drop video file here"
                            : fileName 
                              ? fileName 
                              : "Tap to select or Drag & Drop video clip"}
                        </p>
                        <p className="text-xs text-text-secondary mt-1">
                          {fileSize ? `Selected: ${fileSize} • Tap to replace file` : `MP4, MOV, WEBM, or Screen Recording (Max ${MAX_UPLOAD_MB} MB)`}
                        </p>
                      </div>
                    </label>
                  </div>

                  <div className="p-3.5 rounded-xl bg-forest-green/5 dark:bg-accent-herb/10 border border-forest-green/20 dark:border-accent-herb/20 text-xs text-text-secondary flex items-start gap-2.5">
                    <ChefHat size={16} className="text-forest-green dark:text-accent-herb shrink-0 mt-0.5" />
                    <div className="leading-relaxed space-y-1.5">
                      <p className="font-semibold text-text-main dark:text-white">
                        How to import reels with recipe in the video:
                      </p>
                      <ol className="list-decimal list-inside space-y-1 text-[11px] opacity-90 pl-0.5">
                        <li>In Instagram / TikTok, tap <strong>Share</strong> &gt; <strong>Download</strong> (or record a quick 10–25s screen recording).</li>
                        <li>Select or drag the video file into the box above.</li>
                        <li>Our AI watches the frames, reads on-screen text overlays, and transcribes the audio!</li>
                      </ol>
                    </div>
                  </div>
                </div>
              )}

              {/* Error Message */}
              {error && (
                <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-400 text-xs sm:text-sm flex flex-col gap-3">
                  <div className="flex items-start gap-2.5">
                    <AlertCircle size={18} className="shrink-0 mt-0.5" />
                    <div>
                      <p className="font-bold">
                        {isVideoBlocked ? "Platform Video Stream Restricted" : "Unable to extract recipe"}
                      </p>
                      <p className="mt-1 text-xs opacity-90 leading-relaxed">{error}</p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-red-500/20">
                    {tab !== 'upload' && (
                      <button
                        type="button"
                        onClick={() => {
                          setTab('upload');
                          setError(null);
                          setIsVideoBlocked(false);
                          setTimeout(() => {
                            document.getElementById('video-upload-input')?.click();
                          }, 150);
                        }}
                        className="px-3.5 py-2 rounded-lg bg-forest-green hover:bg-forest-green/90 dark:bg-accent-herb dark:hover:bg-accent-herb/90 text-white dark:text-black font-semibold text-xs transition-colors flex items-center gap-1.5 shadow-sm"
                      >
                        <Video size={14} />
                        <span>Upload Video / Screen Recording (Tap to Pick)</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </>
          ) : (
            /* Review & Edit Extracted Recipe */
            <div className="space-y-4 animate-in fade-in duration-300">
              <div className="p-4 bg-forest-green/5 dark:bg-accent-herb/10 rounded-2xl border border-forest-green/20 dark:border-accent-herb/20">
                <div className="flex flex-col sm:flex-row items-start gap-4">
                  {(editableRecipe?.image || extractedResult.thumbnailUrl || extractedResult.image || extractedResult.recipe?.image) && (
                    <div className="relative w-full sm:w-28 h-28 rounded-xl overflow-hidden shrink-0 border border-border-thin dark:border-border-dark bg-black/10 shadow-xs">
                      <img
                        src={editableRecipe?.image || extractedResult.thumbnailUrl || extractedResult.image || extractedResult.recipe?.image}
                        alt={editableRecipe?.name || 'Recipe thumbnail'}
                        className="w-full h-full object-cover"
                        referrerPolicy="no-referrer"
                      />
                      <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/70 text-[9px] font-bold text-white uppercase tracking-wider">
                        Thumbnail
                      </span>
                    </div>
                  )}
                  <div className="flex-1 w-full">
                    <div className="flex flex-wrap items-center gap-2 mb-2">
                      <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                        extractedResult.confidence === 'high' 
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30' 
                          : 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30'
                      }`}>
                        <Check size={11} />
                        {extractedResult.confidence === 'high' ? 'Verified Fidelity' : 'Ingredients Observed'}
                      </span>
                      {extractedResult.cached && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-blue-500/15 text-blue-700 dark:text-blue-300 border border-blue-500/30">
                          ✓ Instant Cache Hit
                        </span>
                      )}
                      {extractedResult.detectedSource && (
                        <span className="text-[10px] text-text-secondary font-medium">
                          via {extractedResult.detectedSource}
                        </span>
                      )}
                    </div>

                    {/* Editable Recipe Title */}
                    <div className="mb-2">
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-[10px] font-bold uppercase tracking-wider text-text-secondary block">
                          Recipe Title
                        </label>
                        {(!editableRecipe?.name || isGenericRecipeTitle(editableRecipe?.name)) && (
                          <span className="text-[10px] text-amber-600 dark:text-amber-400 font-semibold">
                            Auto-generated title
                          </span>
                        )}
                      </div>
                      <input
                        type="text"
                        aria-label="Recipe title"
                        value={editableRecipe?.name || ''}
                        onChange={(e) => setEditableRecipe(prev => prev ? { ...prev, name: e.target.value } : null)}
                        onBlur={() => {
                          if (!editableRecipe?.name?.trim() || isGenericRecipeTitle(editableRecipe?.name)) {
                            const autoTitle = generateSmartRecipeTitle({
                              title: null,
                              externalTitle: extractedResult?.title,
                              ingredients: editableRecipe?.ingredients,
                              cookware: editableRecipe?.cookware,
                              tags: editableRecipe?.tags,
                              category: editableRecipe?.category,
                              instructions: editableRecipe?.instructions,
                            });
                            setEditableRecipe(prev => prev ? { ...prev, name: autoTitle } : null);
                          }
                        }}
                        className="w-full text-base font-bold text-text-main dark:text-white bg-white dark:bg-black/30 border border-border-thin dark:border-border-dark rounded-xl px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-forest-green"
                        placeholder="Recipe Title (Auto-assigned if left blank)"
                      />
                    </div>

                    {extractedResult.evidenceSummary && (
                      <p className="text-[11px] text-text-secondary/80 mt-1 italic">
                        {extractedResult.evidenceSummary}
                      </p>
                    )}
                  </div>
                </div>

                {/* Editable Servings & Cooking Times */}
                <div className="grid grid-cols-3 gap-2 mt-3 pt-3 border-t border-forest-green/15 dark:border-accent-herb/15 text-xs text-text-secondary">
                  <div>
                    <label className="text-[10px] font-semibold text-text-secondary block mb-0.5">Prep (min)</label>
                    <input
                      type="number"
                      aria-label="Prep time in minutes"
                      value={editableRecipe?.prepTime ?? 0}
                      onChange={(e) => setEditableRecipe(prev => prev ? { ...prev, prepTime: Number(e.target.value) } : null)}
                      className="w-full bg-white dark:bg-black/30 border border-border-thin dark:border-border-dark rounded-lg px-2 py-1 text-xs text-text-main dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-semibold text-text-secondary block mb-0.5">Cook (min)</label>
                    <input
                      type="number"
                      aria-label="Cook time in minutes"
                      value={editableRecipe?.cookTime ?? 0}
                      onChange={(e) => setEditableRecipe(prev => prev ? { ...prev, cookTime: Number(e.target.value) } : null)}
                      className="w-full bg-white dark:bg-black/30 border border-border-thin dark:border-border-dark rounded-lg px-2 py-1 text-xs text-text-main dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-semibold text-text-secondary block mb-0.5">Servings</label>
                    <input
                      type="number"
                      aria-label="Servings"
                      value={editableRecipe?.servings ?? 4}
                      onChange={(e) => setEditableRecipe(prev => prev ? { ...prev, servings: Number(e.target.value) } : null)}
                      className="w-full bg-white dark:bg-black/30 border border-border-thin dark:border-border-dark rounded-lg px-2 py-1 text-xs text-text-main dark:text-white"
                    />
                  </div>
                </div>
              </div>

              {/* Missing Details / Fidelity Notes */}
              {(() => {
                const missingNotes: string[] = Array.isArray(extractedResult.missingDetails)
                  ? extractedResult.missingDetails.map(String).filter((s) => Boolean(s && s.trim()))
                  : typeof extractedResult.missingDetails === 'string' &&
                    (extractedResult.missingDetails as string).trim() &&
                    (extractedResult.missingDetails as string).trim().toLowerCase() !== 'none'
                  ? [(extractedResult.missingDetails as string).trim()]
                  : [];

                if (missingNotes.length === 0) return null;

                return (
                  <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-amber-800 dark:text-amber-300 text-xs">
                    <p className="font-bold flex items-center gap-1.5 mb-1">
                      <AlertCircle size={14} />
                      Fidelity Notes:
                    </p>
                    <ul className="list-disc list-inside space-y-0.5 opacity-90 pl-1">
                      {missingNotes.map((note, i) => (
                        <li key={i}>{note}</li>
                      ))}
                    </ul>
                  </div>
                );
              })()}

              {/* Editable Ingredients with Verified (✓) vs Unspecified (?) Highlighting */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h4 className="text-xs font-bold uppercase text-text-secondary tracking-wider">
                    Ingredients ({editableRecipe?.ingredients?.length || 0})
                  </h4>
                  <span className="text-[10px] text-text-secondary flex items-center gap-2">
                    <span className="inline-flex items-center gap-0.5 text-emerald-600 dark:text-emerald-400 font-bold">✓ Verified</span>
                    <span className="inline-flex items-center gap-0.5 text-amber-600 dark:text-amber-400 font-bold">? To Taste / Unstated</span>
                  </span>
                </div>

                <div className="space-y-1.5 max-h-52 overflow-y-auto custom-scrollbar p-2 rounded-xl bg-gray-50 dark:bg-black/20 border border-border-thin dark:border-border-dark">
                  {editableRecipe?.ingredients?.map((ing, i) => {
                    const effectiveAmt = ing.amount !== undefined && ing.amount !== null ? ing.amount : (ing as any).quantity;
                    const effectiveItem = ing.item || (ing as any).name || '';
                    const isVerified = Boolean(effectiveAmt && Number(effectiveAmt) > 0);
                    return (
                      <div key={ing.id || i} className="flex items-center gap-1.5 text-xs bg-white dark:bg-card-dark p-1.5 rounded-lg border border-border-thin/60 dark:border-border-dark/60">
                        <span 
                          className={`shrink-0 w-4 h-4 rounded flex items-center justify-center font-bold text-[10px] ${
                            isVerified 
                              ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300' 
                              : 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
                          }`}
                          title={isVerified ? "Explicit quantity verified" : "Quantity unstated or to taste"}
                        >
                          {isVerified ? '✓' : '?'}
                        </span>
                        <input
                          type="number"
                          step="any"
                          value={effectiveAmt || ''}
                          placeholder="qty"
                          aria-label={`Amount of ${effectiveItem}`}
                          onChange={(e) => {
                            const val = e.target.value === '' ? 0 : Number(e.target.value);
                            setEditableRecipe(prev => {
                              if (!prev || !prev.ingredients) return prev;
                              const updated = [...prev.ingredients];
                              updated[i] = { ...updated[i], amount: val, quantity: val } as any;
                              return { ...prev, ingredients: updated };
                            });
                          }}
                          className="w-14 px-1.5 py-0.5 text-xs rounded bg-bg-subtle/50 dark:bg-black/30 border border-border-thin dark:border-border-dark text-text-main dark:text-white"
                        />
                        <input
                          type="text"
                          value={ing.unit || ''}
                          placeholder="unit"
                          aria-label={`Unit for ${effectiveItem}`}
                          onChange={(e) => {
                            const val = e.target.value;
                            setEditableRecipe(prev => {
                              if (!prev || !prev.ingredients) return prev;
                              const updated = [...prev.ingredients];
                              updated[i] = { ...updated[i], unit: val };
                              return { ...prev, ingredients: updated };
                            });
                          }}
                          className="w-16 px-1.5 py-0.5 text-xs rounded bg-bg-subtle/50 dark:bg-black/30 border border-border-thin dark:border-border-dark text-text-main dark:text-white"
                        />
                        <input
                          type="text"
                          value={effectiveItem}
                          placeholder="Ingredient item"
                          aria-label={`Ingredient ${i + 1}`}
                          onChange={(e) => {
                            const val = e.target.value;
                            setEditableRecipe(prev => {
                              if (!prev || !prev.ingredients) return prev;
                              const updated = [...prev.ingredients];
                              updated[i] = { ...updated[i], item: val, name: val, original: `${updated[i].amount || ''} ${updated[i].unit || ''} ${val}`.trim() } as any;
                              return { ...prev, ingredients: updated };
                            });
                          }}
                          className="flex-1 px-1.5 py-0.5 text-xs rounded bg-bg-subtle/50 dark:bg-black/30 border border-border-thin dark:border-border-dark text-text-main dark:text-white"
                        />
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Editable Instructions Preview */}
              <div>
                <h4 className="text-xs font-bold uppercase text-text-secondary mb-2 tracking-wider">
                  Preparation Steps ({editableRecipe?.instructions?.length || 0})
                </h4>
                <div className="space-y-2 max-h-48 overflow-y-auto custom-scrollbar p-2.5 rounded-xl bg-gray-50 dark:bg-black/20 border border-border-thin dark:border-border-dark">
                  {editableRecipe?.instructions?.map((ins, i) => (
                    <div key={ins.id || i} className="flex gap-2 items-start text-xs bg-white dark:bg-card-dark p-2 rounded-lg border border-border-thin/60 dark:border-border-dark/60">
                      <span className="font-bold text-forest-green dark:text-accent-herb shrink-0 mt-0.5">{i + 1}.</span>
                      <textarea
                        rows={2}
                        aria-label={`Step ${i + 1}`}
                        value={ins.text || ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          setEditableRecipe(prev => {
                            if (!prev || !prev.instructions) return prev;
                            const updated = [...prev.instructions];
                            updated[i] = { ...updated[i], text: val };
                            return { ...prev, instructions: updated };
                          });
                        }}
                        className="w-full text-xs bg-bg-subtle/40 dark:bg-black/30 border border-border-thin dark:border-border-dark rounded p-1 text-text-main dark:text-white leading-relaxed resize-none focus:outline-none focus:ring-1 focus:ring-forest-green"
                      />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="p-4 sm:p-5 border-t border-border-thin dark:border-border-dark flex items-center justify-end gap-3 bg-bg-subtle/50 dark:bg-black/20 shrink-0">
          <button
            type="button"
            onClick={handleCancel}
            className="px-4 py-2.5 rounded-xl border border-border-thin dark:border-border-dark hover:bg-gray-100 dark:hover:bg-white/5 text-sm font-semibold text-text-secondary hover:text-text-main dark:hover:text-white transition-colors flex items-center gap-1.5"
            title={extractedResult ? "Back to AI Import screen" : "Cancel"}
          >
            {extractedResult ? (
              <>
                <ArrowLeft size={16} />
                <span>Cancel & Back to Import</span>
              </>
            ) : (
              <span>Cancel</span>
            )}
          </button>

          {!extractedResult ? (
            <button
              onClick={handleStartExtraction}
              disabled={isLoading || !quota.allowed || (tab === 'url' && !videoUrl.trim()) || (tab === 'upload' && !fileBase64)}
              className="px-6 py-2.5 rounded-xl bg-forest-green dark:bg-accent-herb text-white dark:text-black text-sm font-bold shadow-lg hover:opacity-95 transition-all flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isLoading ? (
                <>
                  <div className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
                  <span>{loadingStep}</span>
                </>
              ) : (
                /* No sparkles icon on button with text, as explicitly requested */
                <span>Extract Recipe with AI</span>
              )}
            </button>
          ) : (
            <button
              onClick={handleConfirmSave}
              className="px-6 py-2.5 rounded-xl bg-forest-green dark:bg-accent-herb text-white dark:text-black text-sm font-bold shadow-lg hover:opacity-95 transition-all flex items-center gap-2"
            >
              <Check size={18} />
              <span>Save to MyKitchen</span>
              <ArrowRight size={16} />
            </button>
          )}
        </div>
      </Dialog>
    </div>
  );
};

export default AIVideoImportModal;
