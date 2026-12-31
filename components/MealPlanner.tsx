
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Recipe, MealPlan } from '../types';
import { sanitize } from '../utils/validation';
import { addDays, getStartOfWeek, toLocalDateKey } from '../utils/dates';
import * as db from '../services/db';
import OnThisDevice from './OnThisDevice';
import Dialog from './Dialog';
import { findRecipeById, planWeekItems } from '../utils/shopping';
import { ChevronLeft, ChevronRight, Plus, Calendar, Search, Trash2, ShoppingCart, Menu, Timer, X } from 'lucide-react';

interface MealPlannerProps {
  onOpenMenu: () => void;
  allRecipes: Recipe[];
  showToast?: (message: string, type?: 'success' | 'error') => void;
  showConfirm?: (title: string, message: string, onConfirm: () => void) => void;
  showAlert?: (title: string, message: string) => void;
}

const MealPlanner: React.FC<MealPlannerProps> = ({ onOpenMenu, allRecipes, showToast, showConfirm, showAlert }) => {
  // State
  const [currentDate, setCurrentDate] = useState(new Date());
  const [plans, setPlans] = useState<MealPlan[]>([]);
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const [pickerTarget, setPickerTarget] = useState<{date: string, slot: 'breakfast'|'lunch'|'dinner'} | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    loadPlans();
  }, []);

  const loadPlans = async () => {
    const data = await db.getMealPlans();
    setPlans(data);
  };

  const weekStart = toLocalDateKey(getStartOfWeek(currentDate));
  const weekDays = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(getStartOfWeek(currentDate), i)), [weekStart]);

  // On a phone the days are stacked, so today can be far down
  const todayRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (window.matchMedia('(max-width: 767px)').matches) todayRef.current?.scrollIntoView({ block: 'start' });
  }, [weekStart]);

  // --- Handlers ---
  const changeWeek = (delta: number) => {
      setCurrentDate(addDays(currentDate, delta * 7));
  };

  const openPicker = (dateStr: string, slot: 'breakfast'|'lunch'|'dinner') => {
      setPickerTarget({ date: dateStr, slot });
      setSearchQuery('');
      setIsPickerOpen(true);
  };

  const selectRecipe = async (recipe: Recipe) => {
      if (!pickerTarget) return;
      const id = `${pickerTarget.date}_${pickerTarget.slot}`;
      const newPlan: MealPlan = {
          id,
          date: pickerTarget.date,
          slot: pickerTarget.slot,
          recipeId: recipe.id
      };
      await db.upsertMealPlan(newPlan);
      setPlans(prev => [...prev.filter(p => p.id !== id), newPlan]);
      setIsPickerOpen(false);
  };

  const removePlan = async (id: string) => {
      if (showConfirm) {
          showConfirm('Remove Meal', 'Remove this meal from your plan?', async () => {
              await db.deleteMealPlan(id);
              setPlans(prev => prev.filter(p => p.id !== id));
          });
      } else {
          await db.deleteMealPlan(id);
          setPlans(prev => prev.filter(p => p.id !== id));
      }
  };

  const addToShoppingList = async () => {
      // Find plans for current week
      const startStr = toLocalDateKey(weekDays[0]);
      const endStr = toLocalDateKey(weekDays[6]);
      
      const weeklyPlans = plans.filter(p => p.date >= startStr && p.date <= endStr && findRecipeById(allRecipes, p.recipeId));
      
      if (weeklyPlans.length === 0) {
          if (showToast) showToast("No meals planned for this week.", 'error');
          else if (showAlert) showAlert("Empty Schedule", "No meals planned for this week.");
          return;
      }

      const processAdd = async () => {
          const { toAdd, claimed, meals, alreadyListed } = planWeekItems(weeklyPlans, allRecipes, await db.getShoppingList());
          await db.upsertShoppingItems([...toAdd, ...claimed]);
          const message = toAdd.length === 0
              ? "Everything for this week is already on your list."
              : `Added ${toAdd.length} ingredients for ${meals} ${meals === 1 ? 'meal' : 'meals'}.${alreadyListed > 0 ? ` ${alreadyListed} were already on your list.` : ''}`;
          if (showToast) showToast(message);
          else if (showAlert) showAlert("Shopping List", message);
      };

      if (showConfirm) {
          showConfirm(
              'Add to Shopping List', 
              `Add ingredients from ${weeklyPlans.length} ${weeklyPlans.length === 1 ? 'meal' : 'meals'} to your shopping list?`,
              processAdd
          );
      } else {
          await processAdd();
      }
  };

  // --- Computed ---
  const getPlanFor = (dateStr: string, slot: string) => {
      return plans.find(p => p.date === dateStr && p.slot === slot);
  };

  const filteredRecipes = useMemo(() => {
      if (!searchQuery) return allRecipes;
      const q = sanitize(searchQuery).toLowerCase();
      return allRecipes.filter(r => r.name.toLowerCase().includes(q) || r.tags.some(t => t.toLowerCase().includes(q)));
  }, [allRecipes, searchQuery]);

  return (
    <div className="flex-1 overflow-y-auto p-4 md:p-8 bg-bg-white dark:bg-bg-dark">
        <div className="max-w-7xl mx-auto space-y-6">
            
            {/* Header. It stays in view on a phone, where the page opens at today */}
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 max-md:sticky max-md:-top-4 max-md:z-20 max-md:-mx-4 max-md:-mt-4 max-md:px-4 max-md:py-3 max-md:border-b border-border-thin dark:border-border-dark bg-bg-white dark:bg-bg-dark">
                 <div className="flex items-center gap-4">
                     <button onClick={onOpenMenu} aria-label="Menu" data-tooltip="Open Menu" className="md:hidden p-2 rounded-full hover:bg-bg-subtle dark:hover:bg-white/10">
                         <Menu size={24} />
                     </button>
                     <div>
                         <h1 className="text-2xl font-bold font-display text-text-main dark:text-white">Meal Calendar</h1>
                         <OnThisDevice />
                     </div>
                 </div>
                 
                 <div className="max-md:order-last max-md:w-full max-md:justify-between flex items-center gap-2 bg-white dark:bg-card-dark p-1 rounded-lg border border-border-thin dark:border-border-dark shadow-sm">
                     <button onClick={() => changeWeek(-1)} aria-label="Previous week" data-tooltip="Previous Week" className="p-2 hover:bg-bg-subtle dark:hover:bg-white/10 rounded-md"><ChevronLeft size={20} /></button>
                     <span className="px-4 font-mono font-bold text-sm text-text-main dark:text-white">
                         {weekDays[0].toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} - {weekDays[6].toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                     </span>
                     <button onClick={() => changeWeek(1)} aria-label="Next week" data-tooltip="Next Week" className="p-2 hover:bg-bg-subtle dark:hover:bg-white/10 rounded-md"><ChevronRight size={20} /></button>
                 </div>

                 <button onClick={addToShoppingList} aria-label="Add Week to List" data-tooltip="Add this week to Shopping List" className="flex items-center gap-2 px-3 py-2 rounded-lg bg-white dark:bg-card-dark border border-border-thin dark:border-border-dark text-sm font-medium text-text-main dark:text-white hover:bg-bg-subtle dark:hover:bg-white/5 transition-colors">
                     <ShoppingCart size={16} /> <span className="sm:hidden">Add Week</span><span className="max-sm:hidden">Add Week to List</span>
                 </button>
            </div>

            {/* Calendar Grid */}
            <div className="grid grid-cols-1 md:grid-cols-7 gap-4">
                {weekDays.map(day => {
                    const dateStr = toLocalDateKey(day);
                    const isToday = toLocalDateKey(new Date()) === dateStr;
                    
                    return (
                        <div key={dateStr} ref={isToday ? todayRef : undefined} className={`flex flex-col gap-3 min-w-[140px] md:min-w-0 max-md:scroll-mt-36 ${isToday ? 'bg-forest-green/5 dark:bg-accent-herb/10 rounded-xl -m-2 p-2 ring-1 ring-forest-green/20 dark:ring-accent-herb/20' : ''}`}>
                            {/* Day Header */}
                            <div className="text-center p-2 rounded-lg bg-white dark:bg-card-dark border border-border-thin dark:border-border-dark shadow-sm">
                                <span className="block text-xs font-bold uppercase text-text-secondary">{day.toLocaleDateString(undefined, { weekday: 'short' })}</span>
                                <span className="block text-lg font-bold text-text-main dark:text-white">{day.getDate()}</span>
                            </div>

                            {/* Slots */}
                            {(['breakfast', 'lunch', 'dinner'] as const).map(slot => {
                                const plan = getPlanFor(dateStr, slot);
                                const recipe = plan ? findRecipeById(allRecipes, plan.recipeId) : null;
                                
                                return (
                                    <div key={slot} className="flex flex-col">
                                        <span className="text-[10px] font-bold uppercase text-text-secondary mb-1 ml-1">{slot}</span>
                                        {recipe ? (
                                            <div className="group relative p-3 rounded-lg bg-white dark:bg-card-dark border border-forest-green/30 dark:border-accent-herb/30 shadow-sm hover:shadow-md transition-all">
                                                <button onClick={() => removePlan(plan!.id)} aria-label={`Remove ${recipe.name}`} className="show-on-hover absolute top-0 right-0 p-2 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 rounded">
                                                    <Trash2 size={16} />
                                                </button>
                                                <div className="text-sm font-bold text-text-main dark:text-white line-clamp-2 leading-tight mb-1 pr-6">{recipe.name}</div>
                                                <div className="flex items-center gap-1 text-[10px] text-text-secondary">
                                                    <Timer size={10} />
                                                    {(recipe.prepTime || 0) + (recipe.cookTime || 0)}m
                                                </div>
                                            </div>
                                        ) : (
                                            <button 
                                                onClick={() => openPicker(dateStr, slot)}
                                                aria-label={`Add ${slot} on ${day.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}`}
                                                className="p-3 rounded-lg border-2 border-dashed border-border-thin dark:border-border-dark hover:border-forest-green dark:hover:border-accent-herb hover:bg-forest-green/5 dark:hover:bg-accent-herb/5 text-text-secondary transition-all flex items-center justify-center gap-1 h-[60px]"
                                                data-tooltip={`Add ${slot} recipe`}
                                            >
                                                <Plus size={16} />
                                            </button>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    );
                })}
            </div>
        </div>

        {/* Recipe Picker Modal */}
        {isPickerOpen && (
            <div className="fixed inset-0 z-[150] flex items-center justify-center p-4">
                <div className="absolute inset-0 bg-bg-dark/80 backdrop-blur-sm" onClick={() => setIsPickerOpen(false)}></div>
                <Dialog label="Select meal" onClose={() => setIsPickerOpen(false)} className="relative w-full max-w-lg bg-white dark:bg-card-dark rounded-2xl shadow-xl flex flex-col max-h-[80vh] border border-border-thin dark:border-border-dark">
                    <div className="p-4 border-b border-border-thin dark:border-border-dark flex justify-between items-center">
                        <h3 className="font-bold text-lg text-text-main dark:text-white">Select Meal</h3>
                        <button onClick={() => setIsPickerOpen(false)} aria-label="Close" data-tooltip="Close" className="text-text-secondary hover:text-text-main dark:hover:text-white"><X size={24} /></button>
                    </div>
                    
                    <div className="p-4 border-b border-border-thin dark:border-border-dark">
                         <div className="relative">
                             <Search className="absolute left-3 top-2.5 text-text-secondary" size={18} />
                             <input 
                                autoFocus
                                type="text" 
                                value={searchQuery} 
                                onChange={e => setSearchQuery(e.target.value)} 
                                placeholder="Search recipes..." aria-label="Search recipes" 
                                className="w-full pl-10 pr-4 py-2 rounded-lg bg-bg-subtle dark:bg-bg-dark border-none focus:ring-2 focus:ring-forest-green dark:focus:ring-accent-herb text-text-main dark:text-white placeholder:text-text-secondary"
                             />
                         </div>
                    </div>

                    <div className="flex-1 overflow-y-auto p-2 custom-scrollbar">
                        {filteredRecipes.map(recipe => (
                            <button 
                                key={recipe.id} 
                                onClick={() => selectRecipe(recipe)}
                                className="w-full text-left p-3 hover:bg-bg-subtle dark:hover:bg-white/5 rounded-lg flex items-center gap-3 transition-colors"
                            >
                                <div className="size-10 rounded bg-bg-subtle dark:bg-white/10 bg-cover bg-center shrink-0" style={{ backgroundImage: `url("${db.resolveImageUrl(recipe.image || '')}")` }}></div>
                                <div>
                                    <div className="font-bold text-sm text-text-main dark:text-white">{recipe.name}</div>
                                    <div className="text-xs text-text-secondary">{recipe.category} • {(recipe.prepTime || 0) + (recipe.cookTime || 0)}m</div>
                                </div>
                            </button>
                        ))}
                        {filteredRecipes.length === 0 && <p className="text-center p-4 text-text-secondary">No matching recipes.</p>}
                    </div>
                </Dialog>
            </div>
        )}
    </div>
  );
};

export default MealPlanner;
