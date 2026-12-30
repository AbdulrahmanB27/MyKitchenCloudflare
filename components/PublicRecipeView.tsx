import React, { useState, useEffect, useMemo } from 'react';
import { Recipe, Ingredient, Instruction, ShoppingItem } from '../types';
import { formatFraction } from '../utils/format';
import { User, ExternalLink, CookingPot, Lightbulb, Clock, Play, Share, Check, ShoppingCart, Copy, Link as LinkIcon, X, FileText } from 'lucide-react';
import CookMode from './CookMode';
import * as db from '../services/db';
import { v4 as uuidv4 } from 'uuid';

interface PublicRecipeViewProps {
    recipeId: string;
    recipe?: Recipe; // Already loaded, for example from a family's read-only link
    shareToken?: string | null;
    onClose: () => void;
    onSave?: (recipe: Recipe) => void;
}

const PublicRecipeView: React.FC<PublicRecipeViewProps> = ({ recipeId, recipe: loadedRecipe, shareToken, onClose, onSave }) => {
    const [recipe, setRecipe] = useState<Recipe | null>(loadedRecipe ?? null);
    const [loading, setLoading] = useState(!loadedRecipe);
    const [error, setError] = useState('');
    const [currentServings, setCurrentServings] = useState<number>(loadedRecipe?.servings || 1);
    const [isCookMode, setIsCookMode] = useState(false);
    const [showShareModal, setShowShareModal] = useState(false);
    const [imageError, setImageError] = useState(false);
    const [checkedIngredients, setCheckedIngredients] = useState<Set<number>>(new Set());

    const [toast, setToast] = useState<{ message: string, visible: boolean }>({ message: '', visible: false });

    // Escape key listener
    useEffect(() => {
        const handleEsc = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && showShareModal) {
                setShowShareModal(false);
            }
        };
        window.addEventListener('keydown', handleEsc);
        return () => window.removeEventListener('keydown', handleEsc);
    }, [showShareModal]);

    const showToast = (message: string) => {
        setToast({ message, visible: true });
        setTimeout(() => setToast(prev => ({ ...prev, visible: false })), 3000);
    };

    useEffect(() => {
        if (loadedRecipe) return;
        const load = async () => {
            try {
                const data = await db.getSharedRecipe(recipeId, shareToken);
                setRecipe(data);
                setCurrentServings(data.servings || 1);
            } catch (e: any) {
                console.error("Failed to load shared recipe:", e);
                setError(e.message);
            } finally {
                setLoading(false);
            }
        };
        load();
    }, [recipeId, shareToken, loadedRecipe]);

    const groupedIngredients = useMemo(() => {
        if (!recipe) return [];
        const groups = new Map<string, Ingredient[]>();
        
        recipe.ingredients.forEach(ing => {
            const key = ing.section || 'Main';
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key)!.push(ing);
        });
  
        if (recipe.components) {
            recipe.components.forEach(comp => {
                groups.set(comp.label, comp.ingredients);
            });
        }
  
        const result: { title: string, items: Ingredient[] }[] = [];
        if (groups.has('Main')) result.push({ title: 'Main Ingredients', items: groups.get('Main')! });
        
        groups.forEach((items, key) => {
            if (key !== 'Main') result.push({ title: key, items });
        });
        return result;
    }, [recipe]);
  
    const groupedInstructions = useMemo(() => {
        if (!recipe) return [];
        const groups = new Map<string, Instruction[]>();
  
        recipe.instructions.forEach(inst => {
            const key = inst.section || 'Main';
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key)!.push(inst);
        });
  
        if (recipe.components) {
            recipe.components.forEach(comp => {
                groups.set(comp.label, comp.instructions);
            });
        }
  
        const result: { title: string, steps: Instruction[] }[] = [];
        if (groups.has('Main')) result.push({ title: '', steps: groups.get('Main')! });
        
        groups.forEach((steps, key) => {
            if (key !== 'Main') result.push({ title: key, steps });
        });
        return result;
    }, [recipe]);

    // A recipe opened from a family's read-only link has no link of its own
    const hasLink = !!shareToken || !loadedRecipe;

    const getShareUrl = () => {
        const link = `${db.getShareOrigin()}/?recipeId=${encodeURIComponent(recipeId)}`;
        return shareToken ? `${link}&share=${encodeURIComponent(shareToken)}` : link;
    };

    const getRecipeText = () => {
        if (!recipe) return '';
        let text = `${recipe.name}\n\n`;
        text += `Prep: ${recipe.prepTime}m | Cook: ${recipe.cookTime}m | Servings: ${recipe.servings}\n\n`;
        
        text += `INGREDIENTS:\n`;
        groupedIngredients.forEach(group => {
            if (group.title) text += `\n${group.title}:\n`;
            group.items.forEach(ing => {
                text += `- ${formatFraction(ing.amount)} ${ing.unit} ${ing.item}`;
                if (ing.notes) text += ` (${ing.notes})`;
                text += `\n`;
            });
        });

        text += `\nINSTRUCTIONS:\n`;
        groupedInstructions.forEach(group => {
            if (group.title) text += `\n${group.title}:\n`;
            group.steps.forEach((step, idx) => {
                const stepText = typeof step === 'string' ? step : step.text;
                text += `${idx + 1}. ${stepText}\n`;
            });
        });

        if (hasLink) text += `\nShared via MyKitchen: ${getShareUrl()}`;
        return text;
    };

    const handleLinkAction = (action: 'copy' | 'share') => {
        const url = getShareUrl();
        if (action === 'copy') {
            navigator.clipboard.writeText(url);
            showToast('Link copied to clipboard!');
            setShowShareModal(false);
        } else {
            if (navigator.share) {
                navigator.share({ title: recipe?.name || 'Recipe', url }).catch(() => {});
                setShowShareModal(false);
            } else {
                showToast('Sharing not supported on this device');
            }
        }
    };

    const handleTextAction = (action: 'copy' | 'share') => {
        const text = getRecipeText();
        if (action === 'copy') {
            navigator.clipboard.writeText(text);
            showToast('Recipe text copied to clipboard!');
            setShowShareModal(false);
        } else {
            if (navigator.share) {
                navigator.share({ title: recipe?.name || 'Recipe', text }).catch(() => {});
                setShowShareModal(false);
            } else {
                showToast('Sharing not supported on this device');
            }
        }
    };

    const handleToggleIngredient = (idx: number) => {
        const next = new Set(checkedIngredients);
        if (next.has(idx)) next.delete(idx);
        else next.add(idx);
        setCheckedIngredients(next);
    };

    const handleAddToShoppingList = async () => {
        if (!recipe) return;
        
        const itemsToAdd: ShoppingItem[] = [];
        let globalIdx = 0;

        groupedIngredients.forEach(group => {
            group.items.forEach(ing => {
                if (checkedIngredients.has(globalIdx)) {
                    itemsToAdd.push({
                        id: uuidv4(),
                        text: `${formatFraction(ing.amount * (currentServings / (recipe.servings || 1)))} ${ing.unit} ${ing.item}`,
                        isChecked: false,
                        category: ing.section || 'Uncategorized'
                    });
                }
                globalIdx++;
            });
        });

        if (itemsToAdd.length === 0) {
            // If none checked, add all
             let gIdx = 0;
             groupedIngredients.forEach(group => {
                group.items.forEach(ing => {
                    itemsToAdd.push({
                        id: uuidv4(),
                        text: `${formatFraction(ing.amount * (currentServings / (recipe.servings || 1)))} ${ing.unit} ${ing.item}`,
                        isChecked: false,
                        category: ing.section || 'Uncategorized'
                    });
                    gIdx++;
                });
            });
        }

        for (const item of itemsToAdd) {
            await db.upsertShoppingItem(item);
        }
        
        showToast(`Added ${itemsToAdd.length} items to shopping list`);
        setCheckedIngredients(new Set());
    };

    if (loading) return <div className="flex items-center justify-center h-screen text-forest-green dark:text-accent-herb font-bold">Loading...</div>;
    if (error || !recipe) return (
        <div className="flex flex-col items-center justify-center gap-4 h-screen p-8 text-center bg-bg-white dark:bg-bg-dark">
            <h1 className="text-xl font-bold text-text-main dark:text-white">Recipe not available</h1>
            <p className="max-w-sm text-text-secondary dark:text-text-secondary-dark">{error || "This recipe isn't shared any more. It may have been deleted."}</p>
            <button onClick={onClose} className="px-5 py-2.5 rounded-xl bg-forest-green dark:bg-accent-herb text-white dark:text-black font-bold">Go to MyKitchen</button>
        </div>
    );

    const hasPhoto = !!recipe.image && !imageError;
    const originalServings = recipe.servings || 1;
    const scalingFactor = currentServings / originalServings;

    if (isCookMode) {
        return <CookMode recipe={recipe} scalingFactor={scalingFactor} onClose={() => setIsCookMode(false)} />;
    }

    const renderIngredient = (ing: Ingredient, globalIdx: number) => {
        const scaledAmount = ing.amount * scalingFactor;
        let secondaryText = '';
        if (ing.secondaryAmount) {
            const scaledSecondary = ing.secondaryAmount * scalingFactor;
            secondaryText = `(${formatFraction(scaledSecondary)} ${ing.secondaryUnit || ''})`.trim();
        }
        
        const isChecked = checkedIngredients.has(globalIdx);

        return (
            <div className="flex items-start gap-3 w-full" onClick={() => handleToggleIngredient(globalIdx)}>
                 <div className={`mt-1 w-5 h-5 rounded border flex items-center justify-center cursor-pointer transition-colors ${isChecked ? 'bg-forest-green dark:bg-accent-herb border-forest-green dark:border-accent-herb' : 'border-border-thin dark:border-border-dark'}`}>
                    {isChecked && <Check size={14} className="text-white dark:text-black" />}
                </div>
                <span className={`flex-1 cursor-pointer ${isChecked ? 'opacity-50 line-through' : ''}`}>
                    <span className="font-bold text-forest-green dark:text-accent-herb mr-1">{formatFraction(scaledAmount)} {ing.unit}</span>
                    {secondaryText && <span className="text-text-secondary dark:text-gray-400 text-sm mr-1.5 font-medium">{secondaryText}</span>}
                    <span className="text-text-main dark:text-gray-200">{ing.item}</span>
                    {ing.notes && <span className="text-text-secondary text-sm italic ml-1">({ing.notes})</span>}
                </span>
            </div>
        );
    };

    let globalStepCounter = 0;
    let globalIngCounter = 0;

    return (
        <div className="fixed inset-0 z-50 bg-bg-white dark:bg-bg-dark overflow-y-auto animate-in fade-in">
            <header className="sticky top-0 z-50 flex w-full items-center justify-between border-b border-border-thin dark:border-border-dark bg-bg-white/95 dark:bg-bg-dark/95 backdrop-blur-md px-4 py-3 md:px-6">
                <div className="flex items-center gap-4">
                    {onClose && (
                        <button onClick={onClose} className="p-2 -ml-2 rounded-full hover:bg-bg-subtle dark:hover:bg-white/10 transition-colors">
                            <span className="material-symbols-outlined text-text-main dark:text-white">arrow_back</span>
                        </button>
                    )}
                    <h2 className="text-lg font-bold font-display text-text-main dark:text-white line-clamp-1">{recipe.name}</h2>
                </div>
                <div className="text-sm font-medium text-forest-green dark:text-accent-herb bg-forest-green/10 dark:bg-accent-herb/10 px-3 py-1 rounded-full">
                    Read Only
                </div>
            </header>

            <main className="flex flex-col items-center w-full pb-20">
                <div className="flex flex-col w-full max-w-[1024px] px-4 md:px-6 py-6 gap-8">
                    
                    {/* Hero */}
                    <div className="w-full">
                        <div className={`flex flex-col justify-end overflow-hidden rounded-2xl shadow-lg relative bg-gray-100 dark:bg-card-dark ${hasPhoto ? 'min-h-[300px] md:min-h-[400px]' : 'border border-border-thin dark:border-border-dark'}`}>
                            {hasPhoto && (
                                <>
                                    <img
                                        src={db.resolveImageUrl(recipe.image)}
                                        alt={recipe.name}
                                        className="absolute inset-0 w-full h-full object-cover"
                                        referrerPolicy="no-referrer"
                                        onError={() => setImageError(true)}
                                    />
                                    <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/40 to-transparent pointer-events-none"></div>
                                </>
                            )}
                            <div className="flex flex-col p-6 md:p-8 gap-2 z-10">
                                <div className="flex gap-2 mb-1">
                                    <span className={`px-2 py-1 rounded text-xs font-semibold uppercase tracking-wider ${hasPhoto ? 'bg-black/40 backdrop-blur-sm text-white' : 'bg-white dark:bg-white/10 text-text-main dark:text-white'}`}>{recipe.category}</span>
                                </div>
                                <h1 className={`${hasPhoto ? 'text-white drop-shadow-sm' : 'text-text-main dark:text-white'} text-3xl md:text-5xl font-bold font-display leading-tight`}>{recipe.name}</h1>
                                <p className={`${hasPhoto ? 'text-gray-100' : 'text-text-main dark:text-gray-200'} text-sm md:text-base max-w-2xl line-clamp-2 mt-2`}>{recipe.description}</p>
                            </div>
                        </div>
                    </div>

                    {/* Stats */}
                    <div className="flex flex-col md:flex-row gap-6 justify-between items-start md:items-center">
                        <div className="flex flex-wrap gap-3 w-full md:w-auto">
                            <div className="flex min-w-[90px] flex-1 md:flex-none flex-col gap-1 rounded-xl border border-border-thin dark:border-border-dark bg-white dark:bg-card-dark p-3 items-center text-center shadow-sm">
                                <p className="text-text-main dark:text-white text-xl font-bold leading-tight">{recipe.prepTime}m</p>
                                <div className="flex items-center gap-1 text-text-secondary">
                                    <Clock size={16} />
                                    <p className="text-xs font-medium uppercase tracking-wide">Prep</p>
                                </div>
                            </div>
                            <div className="flex min-w-[90px] flex-1 md:flex-none flex-col gap-1 rounded-xl border border-border-thin dark:border-border-dark bg-white dark:bg-card-dark p-3 items-center text-center shadow-sm">
                                <p className="text-text-main dark:text-white text-xl font-bold leading-tight">{recipe.cookTime}m</p>
                                <div className="flex items-center gap-1 text-text-secondary">
                                    <CookingPot size={16} />
                                    <p className="text-xs font-medium uppercase tracking-wide">Cook</p>
                                </div>
                            </div>
                            <div className="flex min-w-[90px] flex-1 md:flex-none flex-col gap-1 rounded-xl border border-border-thin dark:border-border-dark bg-white dark:bg-card-dark p-3 items-center text-center shadow-sm">
                                <p className="text-text-main dark:text-white text-xl font-bold leading-tight">{recipe.servings}</p>
                                <div className="flex items-center gap-1 text-text-secondary">
                                    <span className="material-symbols-outlined text-[16px]">restaurant</span>
                                    <p className="text-xs font-medium uppercase tracking-wide">Yield</p>
                                </div>
                            </div>
                        </div>

                        {/* Actions */}
                        <div className="flex gap-4 w-full md:w-auto overflow-x-auto pb-2 md:pb-0 items-center no-scrollbar">
                            <button onClick={() => setIsCookMode(true)} className="flex items-center gap-2 bg-forest-green dark:bg-accent-herb hover:bg-black dark:hover:bg-herb-hover text-white dark:text-black font-medium py-2 px-4 rounded-xl transition-all group shadow-sm h-[60px] whitespace-nowrap">
                                <Play size={24} fill="currentColor" />
                                <span className="text-sm font-bold">Start Cooking</span>
                            </button>
                            <div className="h-8 w-[1px] bg-border-thin dark:bg-white/10 hidden md:block"></div>
                            <div className="flex gap-2 ml-auto md:ml-0">
                                {onSave && (
                                    <button onClick={() => onSave(recipe)} className="flex items-center justify-center gap-2 bg-text-main dark:bg-white text-white dark:text-black font-bold py-2 px-4 rounded-xl transition-all group h-[60px] shadow-sm ml-2.5">
                                        <Copy size={20} className="text-white dark:text-black" />
                                        <span className="text-sm font-bold whitespace-nowrap">Save to My Kitchen</span>
                                    </button>
                                )}
                                <button onClick={() => setShowShareModal(true)} className="flex flex-col items-center justify-center gap-1 min-w-[64px] group">
                                    <div className="rounded-full bg-bg-subtle dark:bg-white/5 p-2.5 group-hover:bg-forest-green/10 dark:group-hover:bg-accent-herb/10 transition-colors">
                                        <Share size={20} className="text-text-main dark:text-white" />
                                    </div>
                                    <span className="text-text-main dark:text-gray-300 text-[10px] font-medium uppercase">Share</span>
                                </button>
                            </div>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12">
                        {/* Ingredients */}
                        <div className="lg:col-span-4 flex flex-col gap-6 order-2 lg:order-1">
                            <div className="flex flex-col gap-4 bg-bg-subtle dark:bg-white/5 p-4 rounded-xl border border-border-thin dark:border-border-dark">
                                <div className="flex justify-between items-center">
                                    <h3 className="text-xl font-bold text-text-main dark:text-white">Ingredients</h3>
                                </div>
                                <button 
                                    onClick={handleAddToShoppingList}
                                    className="w-full py-2.5 bg-forest-green dark:bg-accent-herb text-white dark:text-black rounded-lg font-bold hover:bg-black dark:hover:bg-herb-hover transition-colors flex items-center justify-center gap-2 shadow-sm"
                                >
                                    <ShoppingCart size={18} />
                                    <span>Add {checkedIngredients.size > 0 ? checkedIngredients.size : 'All'} to List</span>
                                </button>
                                <div className="flex flex-col gap-4">
                                    {groupedIngredients.map((group, gIdx) => (
                                        <div key={gIdx} className="bg-white dark:bg-card-dark rounded-xl border border-border-thin dark:border-border-dark overflow-hidden">
                                            <div className="p-3 bg-bg-subtle dark:bg-white/5 font-bold text-text-main dark:text-white border-b border-border-thin dark:border-border-dark">
                                                {group.title}
                                            </div>
                                            <div className="flex flex-col p-2">
                                                {group.items.map((ing, idx) => {
                                                    const currentIdx = globalIngCounter++;
                                                    return (
                                                        <div key={idx} className="flex items-start gap-3 p-3 border-b last:border-0 border-border-thin dark:border-white/5 hover:bg-bg-subtle dark:hover:bg-white/5 transition-colors">
                                                            <div className="flex-1 text-sm md:text-base font-medium">
                                                                {renderIngredient(ing, currentIdx)}
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        </div>

                        {/* Instructions */}
                        <div className="lg:col-span-8 flex flex-col gap-8 order-1 lg:order-2">
                            <div className="flex flex-col gap-10">
                                {groupedInstructions.map((group, gIdx) => (
                                    <div key={gIdx}>
                                        {group.title && (
                                            <h4 className="text-lg font-bold font-display text-text-main dark:text-white mb-6 border-b border-border-thin dark:border-border-dark pb-2">
                                                {group.title}
                                            </h4>
                                        )}
                                        <div className="flex flex-col gap-8">
                                            {group.steps.map((step, idx) => {
                                                const text = typeof step === 'string' ? step : step.text;
                                                const title = typeof step === 'string' ? null : step.title;
                                                const tip = typeof step === 'string' ? null : step.tip;
                                                const optional = typeof step === 'string' ? false : step.optional;
                                                const stepImage = typeof step === 'string' ? null : step.image;
                                                
                                                if (!optional) globalStepCounter++;

                                                return (
                                                    <div key={idx} className="flex gap-4 relative group">
                                                        <div className="flex-none z-10">
                                                            <div className={`flex items-center justify-center size-10 rounded-full border-2 font-bold transition-colors shadow-sm bg-white dark:bg-card-dark border-border-thin dark:border-gray-600 text-text-secondary`}>
                                                                {optional ? <span className="text-[10px] uppercase">Opt</span> : globalStepCounter}
                                                            </div>
                                                        </div>
                                                        {idx !== group.steps.length - 1 && (
                                                            <div className="absolute left-[19px] top-10 bottom-[-32px] w-[2px] bg-border-thin dark:bg-white/5"></div>
                                                        )}
                                                        <div className="flex flex-col gap-2 pt-1 pb-4 flex-1">
                                                            {title && <h4 className="font-bold text-lg text-text-main dark:text-white">{title}</h4>}
                                                            <p className="text-lg text-text-main dark:text-gray-200 leading-relaxed font-medium">
                                                                {text}
                                                            </p>
                                                            {tip && (
                                                                <div className="flex items-start gap-2 bg-yellow-50 dark:bg-yellow-900/10 text-yellow-800 dark:text-yellow-200 p-3 rounded-lg border border-yellow-200 dark:border-yellow-900/30 text-sm font-medium">
                                                                    <Lightbulb size={16} className="shrink-0 mt-0.5" />
                                                                    <span className="flex-1 min-w-0 break-words whitespace-pre-wrap">{tip}</span>
                                                                </div>
                                                            )}
                                                            {stepImage && (
                                                                <div className="mt-2 rounded-xl overflow-hidden border border-border-thin dark:border-border-dark shadow-sm">
                                                                    <img src={db.resolveImageUrl(stepImage)} alt="Step image" className="w-full h-auto object-cover max-h-[300px]" referrerPolicy="no-referrer" />
                                                                </div>
                                                            )}
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>
                </div>
            </main>

            {/* Toast Notification */}
            {toast.visible && (
                <div className="fixed bottom-4 right-4 z-[100] bg-gray-900 text-white px-4 py-3 rounded-lg shadow-lg flex items-center gap-3 animate-in slide-in-from-bottom-4 fade-in duration-300">
                    <Check size={20} className="text-green-400" />
                    <span className="font-medium text-sm">{toast.message}</span>
                </div>
            )}

            {/* Share Modal */}
            {showShareModal && (
                <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-bg-dark/80 backdrop-blur-sm animate-in fade-in" onClick={() => setShowShareModal(false)}>
                    <div className="bg-white dark:bg-card-dark rounded-2xl shadow-xl w-full max-w-sm overflow-hidden animate-in zoom-in-95 duration-200" onClick={e => e.stopPropagation()}>
                        <div className="p-4 border-b border-border-thin dark:border-border-dark flex justify-between items-center bg-bg-subtle dark:bg-bg-dark">
                            <h3 className="font-bold text-lg flex items-center gap-2 text-text-main dark:text-white">
                                <Share size={18} className="text-forest-green dark:text-accent-herb"/> Share Recipe
                            </h3>
                            <button onClick={() => setShowShareModal(false)} className="p-1 rounded-full hover:bg-bg-subtle dark:hover:bg-white/10 transition-colors text-text-secondary">
                                <X size={20} />
                            </button>
                        </div>
                        <div className="p-6 flex flex-col gap-4">
                            
                            {/* Copy Link Split Button */}
                            {hasLink && <div className="flex flex-col gap-1">
                                <div className="flex w-full rounded-xl border border-border-thin dark:border-border-dark overflow-hidden shadow-sm group">
                                    <button 
                                        onClick={() => handleLinkAction('copy')}
                                        className="flex-1 flex items-center gap-3 p-3 hover:bg-bg-subtle dark:hover:bg-white/5 transition-colors text-left bg-white dark:bg-card-dark"
                                    >
                                        <div className="p-2 rounded-full bg-blue-100 text-blue-600 dark:bg-blue-900/30 dark:text-blue-400">
                                            <LinkIcon size={20} />
                                        </div>
                                        <div className="flex-1">
                                            <p className="font-bold text-text-main dark:text-white text-sm">Copy Link</p>
                                            <p className="text-xs text-text-secondary">Share view-only web link</p>
                                        </div>
                                    </button>
                                    <div className="w-[1px] bg-border-thin dark:border-border-dark"></div>
                                    <button 
                                        onClick={() => handleLinkAction('share')}
                                        className="w-14 flex items-center justify-center hover:bg-bg-subtle dark:hover:bg-white/5 transition-colors text-text-secondary hover:text-forest-green dark:hover:text-accent-herb bg-bg-subtle dark:bg-white/5"
                                        title="Share Link via..."
                                    >
                                        <Share size={20} />
                                    </button>
                                </div>
                            </div>}

                            {/* Copy Text Split Button */}
                            <div className="flex flex-col gap-1">
                                <div className="flex w-full rounded-xl border border-border-thin dark:border-border-dark overflow-hidden shadow-sm group">
                                    <button 
                                        onClick={() => handleTextAction('copy')}
                                        className="flex-1 flex items-center gap-3 p-3 hover:bg-bg-subtle dark:hover:bg-white/5 transition-colors text-left bg-white dark:bg-card-dark"
                                    >
                                        <div className="p-2 rounded-full bg-green-100 text-green-600 dark:bg-green-900/30 dark:text-green-400">
                                            <FileText size={20} />
                                        </div>
                                        <div className="flex-1">
                                            <p className="font-bold text-text-main dark:text-white text-sm">Copy Text</p>
                                            <p className="text-xs text-text-secondary">Ingredients & Instructions</p>
                                        </div>
                                    </button>
                                    <div className="w-[1px] bg-border-thin dark:border-border-dark"></div>
                                    <button 
                                        onClick={() => handleTextAction('share')}
                                        className="w-14 flex items-center justify-center hover:bg-bg-subtle dark:hover:bg-white/5 transition-colors text-text-secondary hover:text-forest-green dark:hover:text-accent-herb bg-bg-subtle dark:bg-white/5"
                                        title="Share Text via..."
                                    >
                                        <Share size={20} />
                                    </button>
                                </div>
                            </div>

                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default PublicRecipeView;
