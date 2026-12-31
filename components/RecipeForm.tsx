
import React, { useState, useEffect, useRef } from 'react';
import { Recipe, Instruction, Ingredient } from '../types';
import { X, Plus, Save, Trash2, Upload, Clipboard, Image as ImageIcon, Lightbulb, Clock, RefreshCw, Users, Loader, CookingPot, AlertCircle, ArrowRightLeft, Scale, Activity, Link as LinkIcon, User, Lock, ChevronDown, Copy, Check, GripVertical, Camera, Sparkles } from 'lucide-react';
import { v4 as uuidv4 } from 'uuid';
import * as db from '../services/db';
import { extractRecipeFromSocialVideo } from '../services/ai';
import { sanitize, isNotEmpty, isValidUrl } from '../utils/validation';
import Checkbox from './Checkbox';
import { DragDropContext, Droppable, Draggable, DropResult } from '@hello-pangea/dnd';

interface RecipeFormProps {
  initialData?: Recipe | null;
  mergedSiblings?: Recipe[];
  onSave: (recipe: Recipe) => void;
  onDelete?: (id: string) => void;
  onClose: () => void;
}

// Local form type allowing string input for amounts (e.g. "1/2")
interface FormIngredient extends Omit<Ingredient, 'amount' | 'secondaryAmount'> {
    amount: string | number;
    secondaryAmount?: string | number;
}

interface IngredientBlock {
    id: string;
    name: string;
    ingredients: FormIngredient[];
}

interface InstructionBlock {
    id: string;
    name: string;
    steps: Instruction[];
}

const RecipeForm: React.FC<RecipeFormProps> = ({ initialData, mergedSiblings = [], onSave, onDelete, onClose }) => {
  const INPUT_CLASS = "w-full px-3 py-2 rounded-lg border border-border-thin dark:border-border-dark bg-bg-subtle dark:bg-card-dark/50 text-text-main dark:text-text-main-dark font-sans outline-none focus:ring-2 focus:ring-forest-green dark:focus:ring-accent-herb transition-all placeholder:text-text-secondary/50";
  const LABEL_CLASS = "block text-sm font-bold text-text-secondary mb-1 dark:text-accent-herb/80";

  const [formData, setFormData] = useState<Partial<Recipe>>({
    name: '',
    description: '',
    category: 'Entrees',
    tags: [],
    cookware: [],
    image: '',
    prepTime: 0,
    cookTime: 0,
    servings: 1,
    yieldUnit: '', 
    video: { url: '', note: '' },
    storageNotes: '',
    source: { name: '', url: '', author: '' },
    addedBy: '',
    nutrition: { calories: undefined, protein: undefined, carbs: undefined, fat: undefined },
    favorite: false,
    archived: false,
    shareToFamily: true, 
    reviews: []
  });

  const currentFamilyId = db.getCurrentFamilyId();
  const pinnedFamilyId = db.getPinnedFamilyId();

  // Sharing State
  const [targetFamilyId, setTargetFamilyId] = useState<string>(() => {
    if (db.isCapacitorActive()) return 'private';
    const activeId = db.getCurrentFamilyId() || db.getPinnedFamilyId();
    if (activeId) return activeId;
    return 'private';
  });
  // syncToFamily removed - derived from targetFamilyId !== 'private'
  const [additionalSyncFamilyIds, setAdditionalSyncFamilyIds] = useState<Set<string>>(new Set());
  const [availableSessions, setAvailableSessions] = useState<any[]>([]);
  
  // Custom Dropdown State
  const [isFamilySelectorOpen, setIsFamilySelectorOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  
  const [isCourseSelectorOpen, setIsCourseSelectorOpen] = useState(false);
  const courseDropdownRef = useRef<HTMLDivElement>(null);

  // Intermediate state for range inputs (string based)
  const [prepTimeStr, setPrepTimeStr] = useState('');
  const [cookTimeStr, setCookTimeStr] = useState('');

  // Upload State
  const [isUploading, setIsUploading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  // Staged image blobs for committing on recipe save (prevents uncommitted/orphaned images)
  const pendingMainImageBlobRef = useRef<Blob | null>(null);
  const pendingStepImageBlobsRef = useRef<Map<string, Blob>>(new Map());

  // JSON Import State
  const [showJsonModal, setShowJsonModal] = useState(false);
  const [jsonText, setJsonText] = useState('');
  const [importUrlInput, setImportUrlInput] = useState('');
  const [isImportingUrl, setIsImportingUrl] = useState(false);

  // Text Area State for Array fields
  const [rawTags, setRawTags] = useState('');
  const [rawCookware, setRawCookware] = useState('');

  // Structured State (Blocks)
  const [ingredientBlocks, setIngredientBlocks] = useState<IngredientBlock[]>([]);
  const [instructionBlocks, setInstructionBlocks] = useState<InstructionBlock[]>([]);

  // Import Ref
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Toast State
  const [toast, setToast] = useState<{ message: string, visible: boolean, type?: 'success' | 'error' }>({ message: '', visible: false, type: 'success' });
  const [showDraftPrompt, setShowDraftPrompt] = useState(false);

  // Draft Management
  const saveDraft = () => {
    const draft = {
      formData,
      ingredientBlocks,
      instructionBlocks,
      rawTags,
      rawCookware,
      prepTimeStr,
      cookTimeStr,
      targetFamilyId,
      additionalSyncFamilyIds: Array.from(additionalSyncFamilyIds)
    };
    db.safeSetItem(initialData ? `mykitchen_recipe_draft_${initialData.id}` : 'mykitchen_recipe_draft_new', JSON.stringify(draft));
  };

  const clearDraft = () => {
    db.safeRemoveItem(initialData ? `mykitchen_recipe_draft_${initialData.id}` : 'mykitchen_recipe_draft_new');
  };

  const restoreDraft = () => {
    const draftStr = db.safeGetItem(initialData ? `mykitchen_recipe_draft_${initialData.id}` : 'mykitchen_recipe_draft_new');
    if (draftStr) {
      try {
        const draft = JSON.parse(draftStr);
        setFormData(draft.formData);
        setIngredientBlocks(draft.ingredientBlocks);
        setInstructionBlocks(draft.instructionBlocks);
        setRawTags(draft.rawTags);
        setRawCookware(draft.rawCookware);
        setPrepTimeStr(draft.prepTimeStr);
        setCookTimeStr(draft.cookTimeStr);
        setTargetFamilyId(draft.targetFamilyId);
        setAdditionalSyncFamilyIds(new Set(draft.additionalSyncFamilyIds));
        showToast("Draft restored!", 'success');
      } catch (e) {
        console.error("Failed to restore draft", e);
      }
    }
  };

  const hasDraft = () => {
    return !!db.safeGetItem(initialData ? `mykitchen_recipe_draft_${initialData.id}` : 'mykitchen_recipe_draft_new');
  };

  useEffect(() => {
    // Don't save draft on initial load before state is set
    const timeout = setTimeout(() => {
      saveDraft();
    }, 1000);
    return () => clearTimeout(timeout);
  }, [formData, ingredientBlocks, instructionBlocks, rawTags, rawCookware, prepTimeStr, cookTimeStr, targetFamilyId, additionalSyncFamilyIds]);

  const showToast = (message: string, type: 'success' | 'error' = 'success') => {
      setToast({ message, visible: true, type });
      setTimeout(() => setToast(prev => ({ ...prev, visible: false })), 3000);
  };

  // Close dropdown when clicking outside
  useEffect(() => {
      const handleClickOutside = (event: MouseEvent) => {
          if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
              setIsFamilySelectorOpen(false);
          }
          if (courseDropdownRef.current && !courseDropdownRef.current.contains(event.target as Node)) {
              setIsCourseSelectorOpen(false);
          }
      };
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const formatTimeRange = (min?: number, max?: number) => {
      if (!min && min !== 0) return '';
      if (max && max > min) return `${min}-${max}`;
      return min.toString();
  };

  const loadRecipeData = (data: Recipe) => {
      setFormData(data);
      setRawTags((data.tags || []).join(', '));
      setRawCookware((data.cookware || []).join(', '));
      
      setPrepTimeStr(formatTimeRange(data.prepTime, data.prepTimeMax));
      setCookTimeStr(formatTimeRange(data.cookTime, data.cookTimeMax));

      // Handle Sharing Default
      if (data.shareToFamily) {
          let target = 'private';
          if (data.familyId) target = data.familyId;
          else if (currentFamilyId) target = currentFamilyId;
          else if (pinnedFamilyId) target = pinnedFamilyId;
          
          setTargetFamilyId(target);

          if (data.tenantIds) {
              setAdditionalSyncFamilyIds(new Set(data.tenantIds.filter(id => id !== target)));
          }
      } else {
          setTargetFamilyId('private');
          setAdditionalSyncFamilyIds(new Set());
      }

      // --- Load Ingredients into Blocks ---
      const ingBlocks: IngredientBlock[] = [];
      const mainIngs = data.ingredients || [];
      
      // Helper to format amount for display (try to recover fraction)
      const formatAmount = (val: number | undefined): string | number => {
          if (val === undefined || val === null || val === 0) return '';
          
          // Check for common fractions with tolerance
          const tolerance = 0.01;
          const fractions: [number, string][] = [
              [1/2, '1/2'], [1/3, '1/3'], [2/3, '2/3'], 
              [1/4, '1/4'], [3/4, '3/4'],
              [1/5, '1/5'], [2/5, '2/5'], [3/5, '3/5'], [4/5, '4/5'],
              [1/6, '1/6'], [5/6, '5/6'],
              [1/8, '1/8'], [3/8, '3/8'], [5/8, '5/8'], [7/8, '7/8']
          ];
          
          const whole = Math.floor(val);
          const decimal = val - whole;
          
          if (decimal < tolerance) return whole > 0 ? whole : ''; 
          
          for (const [fracVal, fracStr] of fractions) {
              if (Math.abs(decimal - fracVal) < tolerance) {
                  return whole > 0 ? `${whole} ${fracStr}` : fracStr;
              }
          }
          
          // If close to whole number (e.g. 0.999)
          if (Math.abs(decimal - 1) < tolerance) return whole + 1;

          return Number(val.toFixed(2)).toString(); // Return formatted decimal if no match
      };

      if (mainIngs.length > 0) {
          const grouped = new Map<string, Ingredient[]>();
          const defaultSection = 'Main Ingredients';
          mainIngs.forEach(ing => {
              const sec = ing.section || defaultSection;
              if (!grouped.has(sec)) grouped.set(sec, []);
              grouped.get(sec)!.push(ing);
          });
          grouped.forEach((ings, sec) => {
              ingBlocks.push({ 
                  id: uuidv4(), 
                  name: sec === defaultSection ? '' : sec, 
                  ingredients: ings.map(i => ({
                      ...i, 
                      id: i.id || uuidv4(),
                      item: i.item || (i as any).name || '',
                      amount: formatAmount(i.amount ?? (i as any).quantity),
                      secondaryAmount: i.secondaryAmount ? formatAmount(i.secondaryAmount) : undefined
                  })) 
              });
          });
      }
      if (data.components && data.components.length > 0) {
          data.components.forEach(comp => {
              ingBlocks.push({ 
                  id: uuidv4(), 
                  name: comp.label, 
                  ingredients: comp.ingredients.map(i => ({
                      ...i, 
                      id: i.id || uuidv4(),
                      item: i.item || (i as any).name || '',
                      amount: formatAmount(i.amount ?? (i as any).quantity),
                      secondaryAmount: i.secondaryAmount ? formatAmount(i.secondaryAmount) : undefined
                  })) 
              });
          });
      }
      if (ingBlocks.length === 0) ingBlocks.push({ id: uuidv4(), name: '', ingredients: [{ id: uuidv4(), amount: '', unit: '', item: '' }] });
      setIngredientBlocks(ingBlocks);

      // --- Load Instructions into Blocks ---
      const instBlocks: InstructionBlock[] = [];
      const mainSteps = data.instructions || [];
      if (mainSteps.length > 0) {
           const grouped = new Map<string, Instruction[]>();
           const defaultSection = 'Main Instructions';
           mainSteps.forEach(inst => {
               const val = inst as unknown as Instruction | string;
               const normalizedInst: Instruction = typeof val === 'string' ? { id: uuidv4(), text: val } : val;
               if (!normalizedInst.id) normalizedInst.id = uuidv4();
               const sec = normalizedInst.section || defaultSection;
               if (!grouped.has(sec)) grouped.set(sec, []);
               grouped.get(sec)!.push(normalizedInst);
           });
           grouped.forEach((steps, sec) => {
               instBlocks.push({ id: uuidv4(), name: sec === defaultSection ? '' : sec, steps });
           });
      }
      if (data.components && data.components.length > 0) {
          data.components.forEach(comp => {
              const steps = comp.instructions.map(i => {
                  const val = i as unknown as Instruction | string;
                  const obj = typeof val === 'string' ? { id: uuidv4(), text: val } : val;
                  if (!obj.id) obj.id = uuidv4();
                  return obj;
              });
              instBlocks.push({ id: uuidv4(), name: comp.label, steps: steps as Instruction[] });
          });
      }
      if (instBlocks.length === 0) instBlocks.push({ id: uuidv4(), name: '', steps: [{ id: uuidv4(), text: '' }] });
      setInstructionBlocks(instBlocks);
  };

  useEffect(() => {
    const sessions = db.getSavedSessions();
    setAvailableSessions(sessions);
    
    if (!initialData) {
        let primary = 'private';
        if (pinnedFamilyId) {
            primary = pinnedFamilyId;
            setTargetFamilyId(pinnedFamilyId);
        } else if (currentFamilyId) {
            primary = currentFamilyId;
            setTargetFamilyId(currentFamilyId);
        } else {
            setTargetFamilyId('private');
        }

        // Default to sync all for new recipes if multiple sessions
        if (sessions.length > 1 && primary !== 'private') {
            setAdditionalSyncFamilyIds(new Set(sessions.filter(s => s.id !== primary).map(s => s.id)));
        }

        setIngredientBlocks([{ id: uuidv4(), name: '', ingredients: [{ id: uuidv4(), amount: '', unit: '', item: '' }] }]);
        setInstructionBlocks([{ id: uuidv4(), name: '', steps: [{ id: uuidv4(), text: '' }] }]);
        
        const lastAuthor = db.safeGetItem('mykitchen_last_author');
        if (lastAuthor) {
            setFormData(prev => ({ ...prev, addedBy: lastAuthor }));
        }

        if (hasDraft()) {
            setShowDraftPrompt(true);
        }
    } else {
        loadRecipeData(initialData);
        if (hasDraft()) {
            setShowDraftPrompt(true);
        }
    }
  }, [initialData, currentFamilyId, pinnedFamilyId]);

  // --- Text Parser Logic ---
  const parseRecipeText = (text: string): Partial<Recipe> | null => {
      const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
      if (lines.length === 0) return null;

      const recipe: Partial<Recipe> = {
          name: lines[0], // Assume first line is title
          ingredients: [],
          instructions: [],
          components: []
      };

      let mode: 'meta' | 'ingredients' | 'instructions' = 'meta';
      const ingredients: Ingredient[] = [];
      const instructions: Instruction[] = [];

      const unitRegex = /^(cup|cups|tbsp|tsp|tablespoon|teaspoon|g|gram|grams|oz|ounce|ounces|lb|lbs|pound|pounds|ml|l|liter|liters|pint|qt|quart|gal|gallon|can|package|pkg|bunch|clove|cloves|slice|slices)\.?$/i;

      for (let i = 1; i < lines.length; i++) {
          const line = lines[i];
          const lowerLine = line.toLowerCase();

          // Detect Section Headers
          if (lowerLine.includes('ingredient')) {
              mode = 'ingredients';
              continue;
          } else if (lowerLine.includes('instruction') || lowerLine.includes('preparation') || lowerLine.includes('method') || lowerLine === 'steps') {
              mode = 'instructions';
              continue;
          }

          if (mode === 'meta') {
              // Try to parse meta data
              const prepMatch = line.match(/prep:?\s*(\d+)/i);
              if (prepMatch) recipe.prepTime = parseInt(prepMatch[1]);
              
              const cookMatch = line.match(/cook:?\s*(\d+)/i);
              if (cookMatch) recipe.cookTime = parseInt(cookMatch[1]);
              
              const servingsMatch = line.match(/servings:?\s*(\d+)/i);
              if (servingsMatch) recipe.servings = parseInt(servingsMatch[1]);
          } else if (mode === 'ingredients') {
              // Heuristic Ingredient Parsing
              // Remove bullets
              const cleanLine = line.replace(/^[\u2022\u00b7\-\*]\s*/, '').trim();
              
              // Try to split by space to find amount/unit
              const parts = cleanLine.split(' ');
              let amountStr = '';
              let unitStr = '';
              let itemStr = '';

              // Check first part for number/fraction
              const firstPart = parts[0];
              const isNumber = /^(\d+([\.,]\d+)?|(\d+\/)?\d+)$/.test(firstPart); // simplified fraction check
              
              if (isNumber) {
                  amountStr = firstPart;
                  // Check second part for unit
                  if (parts.length > 1 && unitRegex.test(parts[1])) {
                      unitStr = parts[1];
                      itemStr = parts.slice(2).join(' ');
                  } else {
                      itemStr = parts.slice(1).join(' ');
                  }
              } else {
                  itemStr = cleanLine;
              }

              // Simple fraction to decimal conversion for storage
              let amountVal = 0;
              if (amountStr) {
                  if (amountStr.includes('/')) {
                      const [n, d] = amountStr.split('/').map(Number);
                      amountVal = n / d;
                  } else {
                      amountVal = parseFloat(amountStr);
                  }
              }

              ingredients.push({
                  id: uuidv4(),
                  amount: amountVal || 0, // Store 0 if parse fail, user can fix
                  unit: unitStr,
                  item: itemStr
              });

          } else if (mode === 'instructions') {
              // Remove numbering (e.g. "1. Mix")
              const cleanLine = line.replace(/^\d+[\.\)]\s*/, '').trim();
              instructions.push({
                  id: uuidv4(),
                  text: cleanLine
              });
          }
      }

      if (ingredients.length > 0) recipe.ingredients = ingredients;
      if (instructions.length > 0) recipe.instructions = instructions;

      return recipe;
  };

  const processImportedData = (data: any) => {
      let recipeData = data;
      if (Array.isArray(data)) recipeData = data[0];
      else if (data.recipes && Array.isArray(data.recipes)) recipeData = data.recipes[0];
      
      // Basic validation
      if (!recipeData.name && !recipeData.ingredients) throw new Error("Invalid format");

      const newData = { ...recipeData };
      if (!initialData) {
          newData.id = uuidv4();
          newData.createdAt = Date.now();
      } else {
          newData.id = initialData.id;
      }
      newData.updatedAt = Date.now();
      
      loadRecipeData(newData);
  };

  // Handle Paste Event for Images & JSON/Text
  useEffect(() => {
      const handlePaste = (e: ClipboardEvent) => {
          if (isUploading) return;
          const items = e.clipboardData?.items;
          if (!items) return;

          // 1. Image Handling
          for (let i = 0; i < items.length; i++) {
              if (items[i].type.indexOf('image') !== -1) {
                  const file = items[i].getAsFile();
                  if (file) {
                      e.preventDefault(); 
                      processImageFile(file);
                      return; 
                  }
              }
          }

          // 2. Text/JSON Handling
          if (initialData) return; // Don't overwrite if editing existing (unless focused on a specific field, which browser handles)

          // Only intercept if we aren't focused on a specific input that accepts text
          const activeTag = document.activeElement?.tagName;
          if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;

          const text = e.clipboardData?.getData('text');
          if (text) {
              e.preventDefault();
              try {
                  // Try JSON first
                  const parsed = JSON.parse(text);
                  processImportedData(parsed);
                  showToast("Imported recipe from clipboard JSON", 'success');
              } catch (e) {
                  // Not JSON, try Text Parsing
                  const textRecipe = parseRecipeText(text);
                  if (textRecipe && (textRecipe.ingredients?.length || textRecipe.instructions?.length)) {
                      // Merge with default form data to ensure structure
                      const merged = { ...formData, ...textRecipe };
                      // Ensure IDs
                      loadRecipeData(merged as Recipe);
                      showToast("Imported recipe from clipboard text", 'success');
                  }
              }
          }
      };
      window.addEventListener('paste', handlePaste);
      return () => window.removeEventListener('paste', handlePaste);
  }, [isUploading, initialData, formData]);

  const parseTimeInput = (val: string) => {
      const parts = val.split('-').map(s => parseInt(s.trim()));
      if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
          return { min: parts[0], max: parts[1] };
      }
      const single = parseInt(val);
      if (!isNaN(single)) return { min: single, max: undefined };
      return { min: 0, max: undefined };
  };

  const parseAmount = (val: string | number): number => {
    if (typeof val === 'number') return val;
    if (!val) return 0;
    const str = val.trim();
    if (str.includes('/')) {
        const parts = str.split(' ');
        if (parts.length === 2) {
            const whole = parseFloat(parts[0]);
            const [num, den] = parts[1].split('/').map(Number);
            return !isNaN(whole) && !isNaN(num) && !isNaN(den) && den !== 0 ? whole + (num / den) : 0;
        } else {
            const [num, den] = str.split('/').map(Number);
            return !isNaN(num) && !isNaN(den) && den !== 0 ? num / den : 0;
        }
    }
    const parsed = parseFloat(str);
    return isNaN(parsed) ? 0 : parsed;
  };

  const getRecipeObject = () => {
    const flatIngredients: Ingredient[] = [];
    ingredientBlocks.forEach(block => {
        block.ingredients.forEach(ing => {
            if (ing.item.trim()) {
                flatIngredients.push({ 
                    ...ing, 
                    item: sanitize(ing.item),
                    unit: sanitize(ing.unit),
                    notes: ing.notes ? sanitize(ing.notes) : undefined,
                    substitution: ing.substitution ? sanitize(ing.substitution) : undefined,
                    amount: parseAmount(ing.amount), 
                    secondaryAmount: (ing.secondaryAmount !== undefined && ing.secondaryAmount !== '') ? parseAmount(ing.secondaryAmount) : undefined,
                    secondaryUnit: ing.secondaryUnit ? sanitize(ing.secondaryUnit) : undefined,
                    section: block.name ? sanitize(block.name) : undefined 
                });
            }
        });
    });

    const flatInstructions: Instruction[] = [];
    instructionBlocks.forEach(block => {
        block.steps.forEach(step => {
            if (step.text.trim()) {
                flatInstructions.push({ 
                    ...step, 
                    text: sanitize(step.text),
                    title: step.title ? sanitize(step.title) : undefined,
                    tip: step.tip ? sanitize(step.tip) : undefined,
                    section: block.name ? sanitize(block.name) : undefined 
                });
            }
        });
    });

    const parseNum = (val: any) => (val === '' || val === undefined) ? 0 : Number(val);
    const parseOptionalNum = (val: any) => (val === '' || val === undefined) ? undefined : Number(val);

    const prep = parseTimeInput(prepTimeStr);
    const cook = parseTimeInput(cookTimeStr);

    const recipeId = initialData?.id || uuidv4();

    return {
      ...formData as Recipe,
      name: sanitize(formData.name || ''),
      description: sanitize(formData.description || ''),
      yieldUnit: sanitize(formData.yieldUnit || ''),
      storageNotes: sanitize(formData.storageNotes || ''),
      addedBy: sanitize(formData.addedBy || ''),
      source: {
          name: sanitize(formData.source?.name || ''),
          url: formData.source?.url ? sanitize(formData.source.url) : '',
          author: sanitize(formData.source?.author || '')
      },
      video: {
          url: formData.video?.url ? sanitize(formData.video.url) : '',
          note: formData.video?.note ? sanitize(formData.video.note) : ''
      },
      prepTime: prep.min,
      prepTimeMax: prep.max,
      cookTime: cook.min,
      cookTimeMax: cook.max,
      servings: parseNum(formData.servings) || 1, 
      nutrition: {
          calories: parseOptionalNum(formData.nutrition?.calories),
          protein: parseOptionalNum(formData.nutrition?.protein),
          carbs: parseOptionalNum(formData.nutrition?.carbs),
          fat: parseOptionalNum(formData.nutrition?.fat),
      },
      id: recipeId,
      tags: rawTags.split(',').map(t => sanitize(t.trim())).filter(Boolean),
      cookware: rawCookware.split(',').map(t => sanitize(t.trim())).filter(Boolean),
      ingredients: flatIngredients,
      instructions: flatInstructions,
      components: [], 
      createdAt: initialData?.createdAt || Date.now(),
      updatedAt: Date.now(),
      shareToFamily: targetFamilyId !== 'private'
    };
  };

  const handleCopyJson = () => {
      const recipe = getRecipeObject();
      
      // Create a clean copy for export/sharing
      // 1. Remove internal/system fields and user-specific flags (favorite)
      const { 
          id, 
          favorite, 
          archived, 
          shareToFamily, 
          familyId, 
          tenantId, 
          createdAt, 
          updatedAt, 
          deleted,
          components, // Legacy field, usually empty
          ...cleanRecipe 
      } = recipe;

      // 2. Remove IDs from ingredients and instructions
      const cleanIngredients = recipe.ingredients.map(({ id, ...rest }) => rest);
      const cleanInstructions = recipe.instructions.map(({ id, ...rest }) => rest);

      const exportData = {
          ...cleanRecipe,
          ingredients: cleanIngredients,
          instructions: cleanInstructions
      };

      navigator.clipboard.writeText(JSON.stringify(exportData, null, 2)).then(() => showToast('Recipe JSON copied (clean format)!', 'success'));
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      const target = e.target as HTMLElement;
      if (target.tagName !== 'TEXTAREA') {
          e.preventDefault();
      }
    }
  };

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    
    const recipe = getRecipeObject();

    // Validation
    if (!isNotEmpty(recipe.name)) {
        showToast("Recipe name is required", 'error');
        return;
    }

    if (recipe.source?.url && !isValidUrl(recipe.source.url)) {
        showToast("Invalid source URL", 'error');
        return;
    }

    setIsSaving(true);

    if (formData.addedBy) {
        db.safeSetItem('mykitchen_last_author', formData.addedBy);
    }

    const oldFamilyId = initialData?.familyId;
    const oldShared = initialData?.shareToFamily;
    
    // Determine if we are moving the recipe
    const isMovingToPrivate = oldShared && targetFamilyId === 'private';
    const isMovingToOtherFamily = oldShared && targetFamilyId !== 'private' && targetFamilyId !== oldFamilyId;

    try {
        // 1. Update Recipe State
        if (targetFamilyId === 'private') {
            recipe.shareToFamily = false;
            recipe.familyId = undefined;
            recipe.tenantIds = [];
        } else {
            recipe.shareToFamily = true;
            recipe.familyId = targetFamilyId === currentFamilyId ? currentFamilyId : targetFamilyId;
            
            const newTenantIds = new Set<string>(additionalSyncFamilyIds);
            newTenantIds.add(targetFamilyId);
            recipe.tenantIds = Array.from(newTenantIds);
        }

        // Upload staged or base64 images when saving
        if (pendingMainImageBlobRef.current && (targetFamilyId !== 'private' || db.hasAuthToken())) {
            try {
                const uploadedUrl = await db.uploadImage(pendingMainImageBlobRef.current);
                recipe.image = uploadedUrl;
                pendingMainImageBlobRef.current = null;
            } catch (e: any) {
                console.warn("Main image upload warning, preserving preview:", e);
            }
        } else if (recipe.image && recipe.image.startsWith('data:') && (targetFamilyId !== 'private' || db.hasAuthToken())) {
            try {
                const blob = await (await fetch(recipe.image)).blob();
                recipe.image = await db.uploadImage(blob);
            } catch (e) {
                console.warn("Failed to upload base64 main image:", e);
            }
        }

        if (recipe.instructions) {
            for (const step of recipe.instructions) {
                if (step.id && pendingStepImageBlobsRef.current.has(step.id) && (targetFamilyId !== 'private' || db.hasAuthToken())) {
                    const blob = pendingStepImageBlobsRef.current.get(step.id);
                    if (blob) {
                        try {
                            step.image = await db.uploadImage(blob);
                            pendingStepImageBlobsRef.current.delete(step.id);
                        } catch (e) {
                            console.warn("Failed to upload pending step image:", e);
                        }
                    }
                } else if (step.image && step.image.startsWith('data:') && (targetFamilyId !== 'private' || db.hasAuthToken())) {
                    try {
                        const blob = await (await fetch(step.image)).blob();
                        step.image = await db.uploadImage(blob);
                    } catch (e) {
                        console.warn("Failed to upload base64 step image:", e);
                    }
                }
            }
        }

        const promises: Promise<any>[] = [];

        // 2. Handle Removals (Stop Syncing)
        const oldFamilyId = initialData?.familyId;
        const oldShared = initialData?.shareToFamily;
        const oldTenantIds = new Set<string>((initialData?.tenantIds || []) as string[]);
        if (oldShared && oldFamilyId) {
            oldTenantIds.add(oldFamilyId);
        }

        // Fetch real siblings to correctly target cross-deletions
        const realSiblings = await Promise.all((initialData?.mergedIds || []).map(id => db.getRecipe(id)));
        const validSiblings = realSiblings.filter(Boolean) as Recipe[];

        oldTenantIds.forEach((oldTid: string) => {
            // If it was in a tenant that is NO LONGER the target AND NOT in additional syncs (or if moving to private)
            if (targetFamilyId === 'private' || (oldTid !== targetFamilyId && !additionalSyncFamilyIds.has(oldTid))) {
                if (oldTid === currentFamilyId) {
                    // Delete from current family backend (but keep local via upsert later)
                    promises.push(db.deleteRecipe(recipe.id, { keepReviews: true }));
                } else {
                    // Check if we have access to delete it
                    const session = availableSessions.find(s => s.id === oldTid);
                    if (session) {
                        const siblingToDelete = validSiblings.find(s => s.familyId === oldTid || s.tenantId === oldTid);
                        const deleteId = siblingToDelete ? siblingToDelete.id : recipe.id;
                        promises.push(db.crossDeleteRecipe(deleteId, oldTid));
                    }
                }
            }
        });

        // 3. Sync to Additional Families
        const oldTenantIdsSet = new Set<string>((initialData?.tenantIds || []) as string[]);
        
        if (targetFamilyId !== 'private' && additionalSyncFamilyIds.size > 0) {
             additionalSyncFamilyIds.forEach(fid => {
                 if (fid !== targetFamilyId) {
                     // Check if this is a newly added family relation
                     const isNewRelation = !oldTenantIdsSet.has(fid);
                     if (isNewRelation) {
                         // Create a truly distinct duplicate to ensure separate family databases do not overwrite each other's primary tenant routing
                         const cloned = { 
                             ...recipe, 
                             id: uuidv4(), 
                             familyId: fid, 
                             tenantId: fid, 
                             tenantIds: recipe.tenantIds, // Share full list of synced tenants
                             shareToFamily: true,
                             updatedAt: Date.now()
                         };
                         promises.push(db.upsertRecipe(cloned));
                     }
                 }
             });
        }

        // 4. Handle Primary Target
        if (targetFamilyId !== 'private') {
            // Always update as the "last used" default for future recipes
            db.switchFamily(targetFamilyId);
        } else {
            // If saved as private, the next one should also default to private
            db.switchFamily('private');
        }

        // Wait for cross-posts and deletes
        if (promises.length > 0) await Promise.all(promises);

        // Finalize
        const targetName = availableSessions.find(s => s.id === targetFamilyId)?.name || 'other family';
        if (targetFamilyId !== 'private' && targetFamilyId !== currentFamilyId) {
            const extraSyncCount = additionalSyncFamilyIds.size;
            showToast(`Recipe transferred to ${targetName}${extraSyncCount > 0 ? ` and synced to ${extraSyncCount} other families` : ''}.`, 'success');
        }
        clearDraft();
        onSave(recipe); 
    } catch (err: any) {
        console.error(err);
        showToast(`Failed to save: ${err.message}`, 'error');
        setIsSaving(false);
    }
  };

  const handleChange = (field: keyof Recipe, value: any) => setFormData(prev => ({ ...prev, [field]: value }));
  const handleNumberChange = (field: keyof Recipe, valueStr: string) => {
    if (valueStr === '') { handleChange(field, '' as any); return; }
    const num = parseFloat(valueStr);
    if (!isNaN(num)) handleChange(field, num);
  };
  const updateNested = (parent: keyof Recipe, field: string, value: any) => setFormData(prev => ({ ...prev, [parent]: { ...prev[parent] as any, [field]: value } }));
  const getNumValue = (val: any) => (val !== undefined && val !== null) ? val : '';
  
  const processImageFile = (file: File) => {
      if (isUploading) return;
      setIsUploading(true); 

      const reader = new FileReader();
      reader.onload = (event) => {
          const img = new Image();
          img.onload = async () => {
              const canvas = document.createElement('canvas');
              let width = img.width;
              let height = img.height;
              const MAX_SIZE = 1200; 
              if (width > height) { if (width > MAX_SIZE) { height *= MAX_SIZE / width; width = MAX_SIZE; } } else { if (height > MAX_SIZE) { width *= MAX_SIZE / height; height = MAX_SIZE; } }
              canvas.width = Math.round(width);
              canvas.height = Math.round(height);
              const ctx = canvas.getContext('2d');
              if (ctx) { 
                  ctx.drawImage(img, 0, 0, canvas.width, canvas.height); 
                  
                  canvas.toBlob((blob) => {
                      if (blob) {
                          pendingMainImageBlobRef.current = blob;
                          const previewUrl = canvas.toDataURL('image/jpeg', 0.85);
                          handleChange('image', previewUrl);
                      }
                      setIsUploading(false);
                  }, 'image/jpeg', 0.85);
              } else {
                  setIsUploading(false);
              }
          };
          img.onerror = () => setIsUploading(false);
          img.src = event.target?.result as string;
      };
      reader.onerror = () => setIsUploading(false);
      reader.readAsDataURL(file);
  };
  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => { const file = e.target.files?.[0]; if (file) processImageFile(file); };

  const processStepImageFile = (file: File, blockId: string, stepId: string) => {
      if (isUploading) return;
      setIsUploading(true); 

      const reader = new FileReader();
      reader.onload = (event) => {
          const img = new Image();
          img.onload = async () => {
              const canvas = document.createElement('canvas');
              let width = img.width;
              let height = img.height;
              const MAX_SIZE = 1200; 
              if (width > height) { if (width > MAX_SIZE) { height *= MAX_SIZE / width; width = MAX_SIZE; } } else { if (height > MAX_SIZE) { width *= MAX_SIZE / height; height = MAX_SIZE; } }
              canvas.width = Math.round(width);
              canvas.height = Math.round(height);
              const ctx = canvas.getContext('2d');
              if (ctx) { 
                  ctx.drawImage(img, 0, 0, canvas.width, canvas.height); 
                  
                  canvas.toBlob((blob) => {
                      if (blob) {
                          pendingStepImageBlobsRef.current.set(stepId, blob);
                          const previewUrl = canvas.toDataURL('image/jpeg', 0.85);
                          updateStepInBlock(blockId, stepId, 'image', previewUrl);
                      }
                      setIsUploading(false);
                  }, 'image/jpeg', 0.85);
              } else {
                  setIsUploading(false);
              }
          };
          img.onerror = () => setIsUploading(false);
          img.src = event.target?.result as string;
      };
      reader.onerror = () => setIsUploading(false);
      reader.readAsDataURL(file);
  };

  const handleStepImageUpload = (e: React.ChangeEvent<HTMLInputElement>, blockId: string, stepId: string) => {
      const file = e.target.files?.[0];
      if (file) processStepImageFile(file, blockId, stepId);
  };

  const handleImportClick = () => {
    fileInputRef.current?.click();
  };

  const handleFileImport = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (e) => {
        try {
            const content = e.target?.result as string;
            const imported = JSON.parse(content);
            processImportedData(imported);
        } catch (err) {
            console.error(err);
            showToast('Failed to parse recipe JSON.', 'error');
        }
        if (fileInputRef.current) fileInputRef.current.value = '';
    };
    reader.readAsText(file);
  };

  const handleTextImport = () => {
      try {
          // Attempt JSON
          const imported = JSON.parse(jsonText);
          processImportedData(imported);
      } catch (e) {
          // Attempt Text
          const textRecipe = parseRecipeText(jsonText);
          if (textRecipe && (textRecipe.ingredients?.length || textRecipe.instructions?.length)) {
              loadRecipeData({ ...formData, ...textRecipe } as Recipe);
          } else {
              showToast("Could not detect valid JSON or recognized recipe text format.", 'error');
              return;
          }
      }
      setShowJsonModal(false);
      setJsonText('');
  };

  const handleUrlImport = async () => {
      const url = importUrlInput.trim();
      if (!url || !isValidUrl(url)) {
          showToast("Please enter a valid recipe website or video URL (https://...)", 'error');
          return;
      }
      setIsImportingUrl(true);
      try {
          const settings = await db.getSettings();
          const res = await extractRecipeFromSocialVideo({ url }, settings);
          if (res.hasRecipe === false || !res.recipe) {
              showToast(res.rejectionReason || "Could not extract a recipe from this URL.", 'error');
              return;
          }
          const importedRecipe: Recipe = {
              ...formData,
              ...res.recipe,
              name: res.recipe.name || res.title || formData.name || 'Imported Recipe',
              image: res.recipe.image || res.thumbnailUrl || res.image || formData.image || '',
              source: res.recipe.source || { name: res.detectedSource || 'Website', url },
          } as Recipe;
          loadRecipeData(importedRecipe);
          setImportUrlInput('');
          showToast(`Imported "${importedRecipe.name}"! Review details and click Save.`, 'success');
      } catch (err: any) {
          showToast(err.message || "Failed to import recipe from URL.", 'error');
      } finally {
          setIsImportingUrl(false);
      }
  };

  // Block Logic Helpers (Simplified for brevity)
  const addIngredientBlock = () => setIngredientBlocks(prev => [...prev, { id: uuidv4(), name: 'New Group', ingredients: [{ id: uuidv4(), amount: '', unit: '', item: '' }] }]);
  const removeIngredientBlock = (blockId: string) => setIngredientBlocks(prev => prev.filter(b => b.id !== blockId));
  const updateIngredientBlockName = (blockId: string, name: string) => setIngredientBlocks(prev => prev.map(b => b.id === blockId ? { ...b, name } : b));
  const addIngredientToBlock = (blockId: string) => setIngredientBlocks(prev => prev.map(b => b.id === blockId ? { ...b, ingredients: [...b.ingredients, { id: uuidv4(), amount: '', unit: '', item: '' }] } : b));
  const updateIngredientInBlock = (blockId: string, ingId: string, field: keyof FormIngredient, value: any) => setIngredientBlocks(prev => prev.map(b => b.id !== blockId ? b : { ...b, ingredients: b.ingredients.map(i => i.id === ingId ? { ...i, [field]: value } : i) }));
  const removeIngredientFromBlock = (blockId: string, ingId: string) => setIngredientBlocks(prev => prev.map(b => b.id !== blockId ? b : { ...b, ingredients: b.ingredients.filter(i => i.id !== ingId) }));
  const toggleIngredientOptional = (blockId: string, ingId: string) => setIngredientBlocks(prev => prev.map(b => b.id !== blockId ? b : { ...b, ingredients: b.ingredients.map(i => i.id === ingId ? { ...i, optional: !i.optional } : i) }));
  const toggleIngredientSub = (blockId: string, ingId: string) => setIngredientBlocks(prev => prev.map(b => b.id !== blockId ? b : { ...b, ingredients: b.ingredients.map(i => i.id === ingId ? { ...i, substitution: i.substitution === undefined ? '' : undefined } : i) }));
  const toggleIngredientSecondary = (blockId: string, ingId: string) => setIngredientBlocks(prev => prev.map(b => b.id !== blockId ? b : { ...b, ingredients: b.ingredients.map(i => i.id === ingId ? { ...i, secondaryAmount: i.secondaryAmount === undefined ? '' : undefined, secondaryUnit: i.secondaryUnit === undefined ? '' : undefined } : i) }));
  const addInstructionBlock = () => setInstructionBlocks(prev => [...prev, { id: uuidv4(), name: 'New Section', steps: [{ id: uuidv4(), text: '' }] }]);
  const removeInstructionBlock = (blockId: string) => setInstructionBlocks(prev => prev.filter(b => b.id !== blockId));
  const updateInstructionBlockName = (blockId: string, name: string) => setInstructionBlocks(prev => prev.map(b => b.id === blockId ? { ...b, name } : b));
  const addStepToBlock = (blockId: string) => setInstructionBlocks(prev => prev.map(b => b.id === blockId ? { ...b, steps: [...b.steps, { id: uuidv4(), text: '' }] } : b));
  const updateStepInBlock = (blockId: string, stepId: string, field: keyof Instruction, value: any) => setInstructionBlocks(prev => prev.map(b => b.id !== blockId ? b : { ...b, steps: b.steps.map(s => s.id === stepId ? { ...s, [field]: value } : s) }));
  const removeStepFromBlock = (blockId: string, stepId: string) => setInstructionBlocks(prev => prev.map(b => b.id !== blockId ? b : { ...b, steps: b.steps.filter(s => s.id !== stepId) }));
  const toggleStepTimer = (blockId: string, stepId: string) => setInstructionBlocks(prev => prev.map(b => b.id !== blockId ? b : { ...b, steps: b.steps.map(s => s.id !== stepId ? s : { ...s, timer: s.timer !== undefined ? undefined : 5 }) }));
  const toggleStepTip = (blockId: string, stepId: string) => setInstructionBlocks(prev => prev.map(b => b.id !== blockId ? b : { ...b, steps: b.steps.map(s => s.id !== stepId ? s : { ...s, tip: s.tip !== undefined ? undefined : '' }) }));
  const toggleStepOptional = (blockId: string, stepId: string) => setInstructionBlocks(prev => prev.map(b => b.id !== blockId ? b : { ...b, steps: b.steps.map(s => s.id !== stepId ? s : { ...s, optional: !s.optional }) }));
  const toggleStepImage = (blockId: string, stepId: string) => setInstructionBlocks(prev => prev.map(b => b.id !== blockId ? b : { ...b, steps: b.steps.map(s => s.id !== stepId ? s : { ...s, image: s.image !== undefined ? undefined : '' }) }));

  const onDragEnd = (result: DropResult) => {
    const { source, destination, type } = result;
    if (!destination) return;
    if (source.droppableId === destination.droppableId && source.index === destination.index) return;

    if (type === 'INGREDIENT') {
        setIngredientBlocks(prev => {
            const newBlocks = [...prev];
            const sourceBlockIndex = newBlocks.findIndex(b => b.id === source.droppableId);
            const destBlockIndex = newBlocks.findIndex(b => b.id === destination.droppableId);
            
            if (sourceBlockIndex === -1 || destBlockIndex === -1) return prev;

            const sourceBlock = { ...newBlocks[sourceBlockIndex], ingredients: [...newBlocks[sourceBlockIndex].ingredients] };
            const [removed] = sourceBlock.ingredients.splice(source.index, 1);

            if (source.droppableId === destination.droppableId) {
                sourceBlock.ingredients.splice(destination.index, 0, removed);
                newBlocks[sourceBlockIndex] = sourceBlock;
            } else {
                const destBlock = { ...newBlocks[destBlockIndex], ingredients: [...newBlocks[destBlockIndex].ingredients] };
                destBlock.ingredients.splice(destination.index, 0, removed);
                newBlocks[sourceBlockIndex] = sourceBlock;
                newBlocks[destBlockIndex] = destBlock;
            }
            return newBlocks;
        });
    } else if (type === 'INSTRUCTION') {
        setInstructionBlocks(prev => {
            const newBlocks = [...prev];
            const sourceBlockIndex = newBlocks.findIndex(b => b.id === source.droppableId);
            const destBlockIndex = newBlocks.findIndex(b => b.id === destination.droppableId);
            
            if (sourceBlockIndex === -1 || destBlockIndex === -1) return prev;

            const sourceBlock = { ...newBlocks[sourceBlockIndex], steps: [...newBlocks[sourceBlockIndex].steps] };
            const [removed] = sourceBlock.steps.splice(source.index, 1);

            if (source.droppableId === destination.droppableId) {
                sourceBlock.steps.splice(destination.index, 0, removed);
                newBlocks[sourceBlockIndex] = sourceBlock;
            } else {
                const destBlock = { ...newBlocks[destBlockIndex], steps: [...newBlocks[destBlockIndex].steps] };
                destBlock.steps.splice(destination.index, 0, removed);
                newBlocks[sourceBlockIndex] = sourceBlock;
                newBlocks[destBlockIndex] = destBlock;
            }
            return newBlocks;
        });
    } else if (type === 'INSTRUCTION_SECTION') {
        setInstructionBlocks(prev => {
            const newBlocks = [...prev];
            const [removed] = newBlocks.splice(source.index, 1);
            newBlocks.splice(destination.index, 0, removed);
            return newBlocks;
        });
    } else if (type === 'INGREDIENT_SECTION') {
        setIngredientBlocks(prev => {
            const newBlocks = [...prev];
            const [removed] = newBlocks.splice(source.index, 1);
            newBlocks.splice(destination.index, 0, removed);
            return newBlocks;
        });
    }
  };

  // Selector Display Logic
  const getTargetFamilyName = () => {
      if (targetFamilyId === 'private') return 'Private (This Device)';
      const session = availableSessions.find(s => s.id === targetFamilyId);
      if (session) return session.name;
      return 'Select Family';
  };

  return (
    <div className="fixed inset-0 z-[150] flex items-center justify-center sm:p-6">
      <div className="absolute inset-0 bg-background-dark/80 backdrop-blur-sm" onClick={onClose}></div>
      <form onSubmit={handleSubmit} onKeyDown={handleKeyDown} className="relative w-full h-full sm:h-auto max-w-4xl bg-white dark:bg-card-dark sm:rounded-2xl shadow-xl flex flex-col sm:max-h-[90vh] border-x border-border-thin dark:border-border-dark overflow-hidden">
        <div className="flex items-center justify-between p-4 md:p-6 border-b border-border-thin dark:border-border-dark">
          <h2 className="text-xl font-bold text-text-main dark:text-text-main-dark">{initialData ? 'Edit Recipe' : 'Add New Recipe'}</h2>
          <div className="flex items-center gap-1">
              {/* Mobile-only icons in header */}
              <div className="flex items-center gap-1 sm:hidden">
                  {!initialData && (
                      <button type="button" onClick={handleImportClick} className="p-2 text-text-secondary hover:text-forest-green dark:hover:text-accent-herb transition-colors" data-tooltip="Upload JSON File"><Upload size={20} /></button>
                  )}
                  {initialData?.id && onDelete && (
                      <button type="button" onClick={() => onDelete(initialData.id)} className="p-2 text-red-500 hover:text-red-600 transition-colors" data-tooltip="Delete Recipe"><Trash2 size={20} /></button>
                  )}
                  {initialData && (
                      <button type="button" onClick={handleCopyJson} className="p-2 text-text-secondary hover:text-forest-green dark:hover:text-accent-herb transition-colors" data-tooltip="Copy Recipe JSON"><Copy size={20} /></button>
                  )}
              </div>
              <button type="button" onClick={onClose} className="p-2 hover:bg-bg-subtle dark:hover:bg-white/10 rounded-full transition-colors"><X size={20} className="text-text-secondary" /></button>
          </div>
        </div>
        
        {showDraftPrompt && (
          <div className="mx-4 md:mx-6 mt-4 p-4 bg-orange-50 dark:bg-orange-900/20 border border-orange-200 dark:border-orange-800 rounded-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div>
                  <h4 className="font-bold text-orange-800 dark:text-orange-300">Unsaved Changes Found</h4>
                  <p className="text-sm text-orange-700 dark:text-orange-400 mt-0.5">You have an auto-saved draft for this recipe.</p>
              </div>
              <div className="flex w-full sm:w-auto gap-2">
                  <button type="button" onClick={() => { clearDraft(); setShowDraftPrompt(false); }} className="flex-1 sm:flex-none px-4 py-2 border border-orange-300 dark:border-orange-700 text-orange-700 dark:text-orange-300 font-bold rounded-lg hover:bg-orange-100 dark:hover:bg-orange-900/40 transition-colors text-sm">Discard</button>
                  <button type="button" onClick={() => { restoreDraft(); setShowDraftPrompt(false); }} className="flex-1 sm:flex-none px-4 py-2 bg-orange-600 hover:bg-orange-700 text-white font-bold rounded-lg transition-colors shadow-sm text-sm">Restore Draft</button>
              </div>
          </div>
        )}

        <div className="flex-1 overflow-y-auto overflow-x-hidden p-4 md:p-6 space-y-8 custom-scrollbar">
          {!initialData && (
            <div className="p-4 rounded-xl bg-forest-green/5 dark:bg-accent-herb/10 border border-forest-green/20 dark:border-accent-herb/20 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
              <div className="flex items-center gap-2 text-xs sm:text-sm font-bold text-forest-green dark:text-accent-herb shrink-0">
                <Sparkles size={16} />
                <span>Import from Website or Video:</span>
              </div>
              <div className="flex-1 flex items-center gap-2">
                <input
                  type="url"
                  value={importUrlInput}
                  onChange={e => setImportUrlInput(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleUrlImport();
                    }
                  }}
                  placeholder="Paste any recipe website URL, YouTube, Instagram Reel, or TikTok link..."
                  className="flex-1 px-3 py-2 rounded-lg border border-border-thin dark:border-border-dark bg-white dark:bg-card-dark text-xs sm:text-sm text-text-main dark:text-white outline-none focus:ring-2 focus:ring-forest-green"
                  disabled={isImportingUrl}
                />
                <button
                  type="button"
                  onClick={handleUrlImport}
                  disabled={isImportingUrl || !importUrlInput.trim()}
                  className="px-4 py-2 rounded-lg bg-forest-green dark:bg-accent-herb text-white text-xs sm:text-sm font-bold flex items-center gap-1.5 disabled:opacity-50 hover:opacity-90 transition-opacity shrink-0"
                >
                  {isImportingUrl ? <Loader size={14} className="animate-spin" /> : <LinkIcon size={14} />}
                  <span>{isImportingUrl ? 'Importing...' : 'Import URL'}</span>
                </button>
              </div>
            </div>
          )}
          <DragDropContext onDragEnd={onDragEnd}>
          {/* Basics */}
          <section className="space-y-4">
             <div className="flex items-center justify-between border-b border-border-thin dark:border-border-dark pb-2">
                 <h3 className="text-lg font-bold text-forest-green dark:text-accent-herb">Basics</h3>
                 
                 {/* Custom Family Selector */}
                 <div className="relative" ref={dropdownRef}>
                     <button 
                        type="button"
                        onClick={() => setIsFamilySelectorOpen(!isFamilySelectorOpen)}
                         className={`${INPUT_CLASS} flex items-center justify-between text-left min-w-[200px] gap-2`}
                     >
                         <div className="flex items-center gap-2 overflow-hidden">
                           {targetFamilyId === 'private' ? <Lock size={14} className="text-forest-green dark:text-accent-herb shrink-0" /> : <Users size={14} className="text-forest-green dark:text-accent-herb shrink-0" />}
                           <span className="text-sm font-medium truncate">{getTargetFamilyName()}</span>
                         </div>
                         <ChevronDown size={14} className={`text-text-secondary transition-transform shrink-0 ${isFamilySelectorOpen ? 'rotate-180' : ''}`} />
                     </button>

                     {isFamilySelectorOpen && (
                         <div className="absolute right-0 top-full mt-2 w-56 bg-white dark:bg-card-dark rounded-xl shadow-xl border border-border-thin dark:border-border-dark overflow-hidden z-20 animate-in fade-in zoom-in-95 duration-200">
                             <div className="py-1">
                                 {db.isCapacitorActive() && (
                                     <>
                                         <button
                                            type="button"
                                            onClick={() => { 
                                                setTargetFamilyId('private'); 
                                                setAdditionalSyncFamilyIds(new Set());
                                                setIsFamilySelectorOpen(false); 
                                            }}
                                            className={`w-full text-left px-4 py-3 flex items-center gap-3 hover:bg-gray-50 dark:hover:bg-white/5 transition-colors ${targetFamilyId === 'private' ? 'bg-forest-green/5 dark:bg-accent-herb/10 text-forest-green dark:text-accent-herb' : 'text-text-main dark:text-text-main-dark'}`}
                                         >
                                             <Lock size={16} />
                                             <span className="text-sm font-bold">Private (This Device)</span>
                                             {targetFamilyId === 'private' && <Check size={14} className="ml-auto" />}
                                         </button>
                                         <div className="h-px bg-border-thin dark:border-border-dark mx-3 my-1"></div>
                                     </>
                                 )}
                                 {availableSessions.map(s => {
                                     const isPrimary = targetFamilyId === s.id;
                                     const isSynced = additionalSyncFamilyIds.has(s.id);
                                     
                                     return (
                                         <div key={s.id} className={`w-full flex items-center hover:bg-gray-50 dark:hover:bg-white/5 transition-colors ${isPrimary ? 'bg-forest-green/5 dark:bg-accent-herb/10' : ''}`}>
                                             <button
                                                type="button"
                                                onClick={() => { 
                                                    setTargetFamilyId(s.id); 
                                                    setAdditionalSyncFamilyIds(prev => {
                                                        const next = new Set(prev);
                                                        next.delete(s.id);
                                                        // If we switch primary, we might want to add the old primary to sync list?
                                                        // For now, let's keep it simple: switching primary keeps other syncs but removes new primary from sync list.
                                                        if (targetFamilyId !== 'private' && targetFamilyId !== s.id) {
                                                            next.add(targetFamilyId);
                                                        }
                                                        return next;
                                                    });
                                                    setIsFamilySelectorOpen(false); 
                                                }}
                                                className={`flex-1 text-left px-4 py-3 flex items-center gap-3 ${isPrimary ? 'text-forest-green dark:text-accent-herb' : 'text-text-main dark:text-text-main-dark'}`}
                                             >
                                                 <Users size={16} />
                                                 <div className="flex flex-col">
                                                     <span className="text-sm font-bold">{s.name}</span>
                                                 </div>
                                                 {isPrimary && <Check size={14} className="ml-auto" />}
                                             </button>
                                             
                                             {targetFamilyId !== 'private' && !isPrimary && (
                                                 <div className="pr-4 pl-2 h-full flex items-center">
                                                     <Checkbox 
                                                        checked={isSynced} 
                                                        onChange={(newChecked) => {
                                                            setAdditionalSyncFamilyIds(prev => {
                                                                const next = new Set(prev);
                                                                if (!newChecked) next.delete(s.id);
                                                                else next.add(s.id);
                                                                return next;
                                                            });
                                                        }}
                                                        size="sm"
                                                        className="cursor-pointer"
                                                     />
                                                 </div>
                                             )}
                                         </div>
                                     );
                                 })}
                             </div>
                         </div>
                     )}
                 </div>
             </div>
             
             {/* ... Inputs same as before ... */}
             <div className="grid md:grid-cols-2 gap-4">
                 <div className="space-y-4">
                  <div><label className={LABEL_CLASS}>Name *</label><input required type="text" value={formData.name || ''} onChange={e => handleChange('name', e.target.value)} className={INPUT_CLASS} placeholder="Recipe Title" /></div>
                  <div>
                      <label className={LABEL_CLASS}>Course</label>
                      <div className="relative" ref={courseDropdownRef}>
                          <button 
                              type="button"
                              onClick={() => setIsCourseSelectorOpen(!isCourseSelectorOpen)}
                              className={`${INPUT_CLASS} flex items-center justify-between text-left`}
                          >
                              <span>{formData.category || 'Entrees'}</span>
                              <ChevronDown size={16} className={`text-text-secondary transition-transform ${isCourseSelectorOpen ? 'rotate-180' : ''}`} />
                          </button>
                          
                          {isCourseSelectorOpen && (
                              <div className="absolute left-0 top-full mt-1 w-full bg-white dark:bg-card-dark rounded-xl shadow-xl border border-border-thin dark:border-border-dark overflow-hidden z-20 animate-in fade-in zoom-in-95 duration-200">
                                  <div className="py-1">
                                      {['Entrees', 'Sides', 'Desserts'].map(course => (
                                          <button
                                              key={course}
                                              type="button"
                                              onClick={() => { handleChange('category', course); setIsCourseSelectorOpen(false); }}
                                              className={`w-full text-left px-4 py-3 hover:bg-gray-50 dark:hover:bg-white/5 transition-colors ${formData.category === course || (!formData.category && course === 'Entrees') ? 'bg-forest-green/5 dark:bg-accent-herb/10 text-forest-green dark:text-accent-herb font-bold' : 'text-text-main dark:text-text-main-dark'}`}
                                          >
                                              {course}
                                          </button>
                                      ))}
                                  </div>
                              </div>
                          )}
                      </div>
                  </div>
                </div>
                <div><label className={LABEL_CLASS}>Description</label><textarea value={formData.description || ''} onChange={e => handleChange('description', e.target.value)} rows={4} className={`${INPUT_CLASS} resize-none`} placeholder="Short description..." /></div>
             </div>
             {/* ... Time Inputs ... */}
             <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
               <div className="col-span-1">
                   <label className={LABEL_CLASS}>Prep Time</label>
                   <input type="text" value={prepTimeStr} onChange={e => setPrepTimeStr(e.target.value)} className={INPUT_CLASS} placeholder="e.g. 15" />
               </div>
               <div className="col-span-1">
                   <label className={LABEL_CLASS}>Cook Time</label>
                   <input type="text" value={cookTimeStr} onChange={e => setCookTimeStr(e.target.value)} className={INPUT_CLASS} placeholder="e.g. 30" />
               </div>
               <div className="col-span-2 md:col-span-1">
                   <label className={LABEL_CLASS}>Yield</label>
                   <div className="flex gap-2">
                       <input 
                           type="number" 
                           value={getNumValue(formData.servings)} 
                           onChange={e => handleNumberChange('servings', e.target.value)} 
                           className="w-16 px-1 h-10 rounded-lg border border-border-thin dark:border-border-dark bg-bg-subtle dark:bg-card-dark/50 text-text-main dark:text-text-main-dark font-sans outline-none focus:ring-2 focus:ring-forest-green dark:focus:ring-accent-herb transition-all text-center shrink-0" 
                           placeholder="1" 
                       />
                       <input 
                           type="text" 
                           value={formData.yieldUnit || ''} 
                           onChange={e => handleChange('yieldUnit', e.target.value)} 
                           className="flex-1 h-10 px-3 rounded-lg border border-border-thin dark:border-border-dark bg-bg-subtle dark:bg-card-dark/50 text-text-main dark:text-text-main-dark font-sans outline-none focus:ring-2 focus:ring-forest-green dark:focus:ring-accent-herb transition-all placeholder:text-text-secondary/50 min-w-0" 
                           placeholder="servings" 
                       />
                   </div>
               </div>
             </div>
             <div className="grid md:grid-cols-2 gap-4">
                <div>
                    <label className={LABEL_CLASS}>Tags</label>
                    <input type="text" value={rawTags} onChange={e => setRawTags(e.target.value)} className={INPUT_CLASS} placeholder="Healthy, Quick..." />
                </div>
                <div>
                    <label className={`${LABEL_CLASS} !flex items-center gap-2`}><CookingPot size={16} /> Required Cookware</label>
                    <input type="text" value={rawCookware} onChange={e => setRawCookware(e.target.value)} className={INPUT_CLASS} placeholder="Dutch Oven, Blender..." />
                </div>
             </div>
             <div className="pt-2">
                 <div className="flex items-center justify-between mb-1.5">
                     <label className={LABEL_CLASS}>Cover Image</label>
                     {formData.image && (
                         <button
                             type="button"
                             onClick={() => {
                                 handleChange('image', '');
                                 pendingMainImageBlobRef.current = null;
                             }}
                             className="text-xs text-red-500 hover:text-red-600 flex items-center gap-1 font-medium transition-colors"
                         >
                             <X size={14} /> Remove Image
                         </button>
                     )}
                 </div>

                 {formData.image ? (
                     <div className="relative w-full rounded-xl overflow-hidden border border-border-thin dark:border-border-dark bg-bg-subtle dark:bg-card-dark mb-2 max-h-[220px] flex items-center justify-center group shadow-sm">
                         <img
                             src={db.resolveImageUrl(formData.image)}
                             alt="Recipe preview"
                             className="w-full h-full max-h-[220px] object-cover"
                             referrerPolicy="no-referrer"
                         />
                         <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
                             <label className="px-3 py-1.5 bg-white text-black text-xs font-semibold rounded-lg cursor-pointer hover:bg-gray-100 flex items-center gap-1.5 shadow">
                                 <Upload size={14} /> Change Photo
                                 <input type="file" accept="image/*" onChange={handleImageUpload} className="hidden" disabled={isUploading} />
                             </label>
                             <label className="px-3 py-1.5 bg-white text-black text-xs font-semibold rounded-lg cursor-pointer hover:bg-gray-100 flex items-center gap-1.5 shadow">
                                 <Camera size={14} /> Retake
                                 <input type="file" accept="image/*" capture="environment" onChange={handleImageUpload} className="hidden" disabled={isUploading} />
                             </label>
                         </div>
                     </div>
                 ) : null}

                 <div className="flex gap-2">
                     <input type="text" value={formData.image || ''} onChange={e => handleChange('image', e.target.value)} className={INPUT_CLASS} placeholder="https://..." disabled={isUploading} />
                     <label className={`p-2 border border-border-thin dark:border-border-dark rounded cursor-pointer transition-colors flex items-center justify-center ${isUploading ? 'bg-bg-subtle dark:bg-white/10 cursor-not-allowed' : 'hover:bg-bg-subtle dark:hover:bg-white/5 bg-white dark:bg-card-dark'}`} data-tooltip="Upload Image">
                         <input type="file" accept="image/*" onChange={handleImageUpload} className="hidden" disabled={isUploading} />
                         {isUploading ? <Loader className="animate-spin text-forest-green dark:text-accent-herb" size={20} /> : <Upload size={20} className="text-forest-green dark:text-accent-herb" />}
                     </label>
                     <label className={`p-2 border border-border-thin dark:border-border-dark rounded cursor-pointer transition-colors flex items-center justify-center ${isUploading ? 'bg-bg-subtle dark:bg-white/10 cursor-not-allowed' : 'hover:bg-bg-subtle dark:hover:bg-white/5 bg-white dark:bg-card-dark'}`} data-tooltip="Take Photo">
                         <input type="file" accept="image/*" capture="environment" onChange={handleImageUpload} className="hidden" disabled={isUploading} />
                         {isUploading ? <Loader className="animate-spin text-forest-green dark:text-accent-herb" size={20} /> : <Camera size={20} className="text-forest-green dark:text-accent-herb" />}
                     </label>
                 </div>
             </div>
          </section>

                       <section className="space-y-4">
             <h3 className="text-lg font-bold text-forest-green dark:text-accent-herb border-b border-border-thin dark:border-border-dark pb-2">Ingredients</h3>
             <Droppable droppableId="ingredient-sections" type="INGREDIENT_SECTION">
               {(provided) => (
                 <div {...provided.droppableProps} ref={provided.innerRef} className="space-y-2">
                   {ingredientBlocks.map((block, bIdx) => (
                     <Draggable key={block.id} draggableId={block.id} index={bIdx} {...({} as any)}>
                       {(provided, snapshot) => (
                         <div 
                           ref={provided.innerRef} 
                           {...provided.draggableProps}
                           className={`relative mb-6 last:mb-0 p-3 rounded-xl border transition-all ${snapshot.isDragging ? 'bg-bg-subtle dark:bg-card-dark shadow-2xl border-forest-green/20 dark:border-accent-herb/20 z-[160]' : 'border-transparent'}`}
                         >
                            <div className="flex items-center gap-2 mb-3">
                                <div {...provided.dragHandleProps} className="cursor-grab active:cursor-grabbing text-forest-green/30 dark:text-accent-herb/30 hover:text-forest-green dark:hover:text-accent-herb transition-colors shrink-0">
                                    <GripVertical size={20} />
                                </div>
                                <input type="text" value={block.name} onChange={e => updateIngredientBlockName(block.id, e.target.value)} placeholder={bIdx === 0 ? "Main Ingredients" : "Section Name"} className="bg-transparent font-bold text-forest-green dark:text-accent-herb placeholder:text-forest-green/40 dark:placeholder:text-accent-herb/40 focus:outline-none w-full"/>
                                {ingredientBlocks.length > 1 && <button type="button" onClick={() => removeIngredientBlock(block.id)} className="text-red-400 p-1"><Trash2 size={16}/></button>}
                            </div>
                            <Droppable droppableId={block.id} type="INGREDIENT">
                               {(provided) => (
                                 <div {...provided.droppableProps} ref={provided.innerRef} className="space-y-2">
                                {block.ingredients.map((ing, index) => (
                                         <Draggable key={ing.id} draggableId={ing.id} index={index} {...({} as any)}>
                                           {(provided, snapshot) => (
                                             <div 
                                               ref={provided.innerRef} 
                                               {...provided.draggableProps} 
                                               className={`flex flex-col py-2 transition-colors border-b border-border-thin/50 dark:border-border-dark/50 last:border-0 ${snapshot.isDragging ? 'bg-bg-subtle dark:bg-card-dark shadow-lg rounded-lg border-none z-50' : ''}`}
                                             >
                                                 <div className="flex flex-col sm:flex-row gap-2">
                                                     <div className="flex items-center gap-2 flex-1 min-w-0">
                                                         <div {...provided.dragHandleProps} className="cursor-grab active:cursor-grabbing text-text-secondary/40 hover:text-text-secondary transition-colors shrink-0">
                                                             <GripVertical size={18} />
                                                         </div>
                                                <input type="text" placeholder="Item Name" value={ing.item || ''} onChange={e => updateIngredientInBlock(block.id, ing.id, 'item', e.target.value)} className={`w-full p-2 rounded-md border border-border-thin dark:border-border-dark bg-bg-subtle dark:bg-card-dark/50 focus:ring-2 focus:ring-forest-green dark:focus:ring-accent-herb focus:outline-none text-sm font-medium ${ing.optional ? 'text-text-secondary italic' : 'text-text-main dark:text-white'}`} />
                                            </div>
                                            <div className="flex items-center justify-between sm:justify-start gap-2 pl-6 sm:pl-0 flex-wrap">
                                                <div className="flex gap-2 items-center">
                                                    <input type="text" placeholder="Amt" value={ing.amount} onChange={e => {
                                                        const value = e.target.value;
                                                        if (value === '' || /^[0-9./\s]*$/.test(value)) {
                                                            updateIngredientInBlock(block.id, ing.id, 'amount', value);
                                                        }
                                                    }} className="w-16 p-2 rounded-md border border-border-thin dark:border-border-dark bg-bg-subtle dark:bg-card-dark/50 focus:ring-2 focus:ring-forest-green dark:focus:ring-accent-herb focus:outline-none text-sm text-center text-text-main dark:text-white" />
                                                    <input type="text" placeholder="Unit" value={ing.unit || ''} onChange={e => updateIngredientInBlock(block.id, ing.id, 'unit', e.target.value)} className="w-20 p-2 rounded-md border border-border-thin dark:border-border-dark bg-bg-subtle dark:bg-card-dark/50 focus:ring-2 focus:ring-forest-green dark:focus:ring-accent-herb focus:outline-none text-sm text-text-main dark:text-white" />
                                                </div>
                                                <div className="flex gap-1 items-center justify-end sm:justify-start pl-2 border-l border-border-thin dark:border-border-dark ml-2">
                                                      <button type="button" onClick={() => toggleIngredientOptional(block.id, ing.id)} className={`p-1.5 rounded transition-colors ${ing.optional ? 'text-blue-500 bg-blue-50 dark:bg-blue-900/20' : 'text-gray-400 hover:text-blue-400'}`} data-tooltip="Toggle Optional"><AlertCircle size={16} /></button>
                                                      <button type="button" onClick={() => toggleIngredientSecondary(block.id, ing.id)} className={`p-1.5 rounded transition-colors ${ing.secondaryAmount !== undefined ? 'text-purple-500 bg-purple-50 dark:bg-purple-900/20' : 'text-gray-400 hover:text-purple-400'}`} data-tooltip="Add Secondary Measurement"><Scale size={16} /></button>
                                                      <button type="button" onClick={() => toggleIngredientSub(block.id, ing.id)} className={`p-1.5 rounded transition-colors ${ing.substitution !== undefined ? 'text-orange-500 bg-orange-50 dark:bg-orange-900/20' : 'text-gray-400 hover:text-orange-400'}`} data-tooltip="Add Substitution"><ArrowRightLeft size={16} /></button>
                                                      <button type="button" onClick={() => removeIngredientFromBlock(block.id, ing.id)} className="text-red-400 p-1.5 hover:bg-red-50 dark:hover:bg-red-900/10 rounded" data-tooltip="Delete Ingredient"><Trash2 size={16} /></button>
                                                </div>
                                            </div>
                                        </div>
                                        
                                        {/* Secondary & Substitution Rows */}
                                        {(ing.secondaryAmount !== undefined || ing.substitution !== undefined) && (
                                           <div className="w-full flex flex-col gap-2 mt-2 pt-2 border-t border-dashed border-border-thin dark:border-border-dark pl-6">
                                               {ing.secondaryAmount !== undefined && (
                                                   <div className="flex gap-2 items-center">
                                                       <div className="w-5 flex justify-center shrink-0"><Scale size={14} className="text-purple-400" /></div>
                                                       <input type="text" placeholder="Sec. Amt" value={ing.secondaryAmount || ''} onChange={e => {
                                                            const value = e.target.value;
                                                            if (value === '' || /^[0-9./\s]*$/.test(value)) {
                                                                updateIngredientInBlock(block.id, ing.id, 'secondaryAmount', value);
                                                            }
                                                        }} className="w-20 p-1.5 rounded border border-border-thin dark:border-border-dark bg-bg-subtle dark:bg-card-dark/50 text-xs text-center" />
                                                       <input type="text" placeholder="Sec. Unit (e.g. g)" value={ing.secondaryUnit || ''} onChange={e => updateIngredientInBlock(block.id, ing.id, 'secondaryUnit', e.target.value)} className="flex-1 p-1.5 rounded border border-border-thin dark:border-border-dark bg-bg-subtle dark:bg-card-dark/50 text-xs" />
                                                   </div>
                                               )}
                                               {ing.substitution !== undefined && (
                                                   <div className="flex gap-2 items-center">
                                                       <div className="w-5 flex justify-center shrink-0"><ArrowRightLeft size={14} className="text-orange-400" /></div>
                                                       <input type="text" placeholder="Substitution notes..." value={ing.substitution || ''} onChange={e => updateIngredientInBlock(block.id, ing.id, 'substitution', e.target.value)} className="flex-1 p-1.5 rounded border border-border-thin dark:border-border-dark bg-bg-subtle dark:bg-card-dark/50 text-xs" />
                                                   </div>
                                               )}
                                           </div>
                                        )}
                                    </div>
                                          )}
                                        </Draggable>
                                    ))}
                                    {provided.placeholder}
                                    <button type="button" onClick={() => addIngredientToBlock(block.id)} className="text-sm font-bold text-forest-green dark:text-accent-herb flex items-center gap-1 mt-2 hover:underline"><Plus size={16} /> Add Ingredient</button>
                                 </div>
                               )}
                             </Droppable>
                          </div>
                        )}
                      </Draggable>
                   ))}
                   {provided.placeholder}
                 </div>
               )}
             </Droppable>
             <button type="button" onClick={addIngredientBlock} className="w-full py-2 border-2 border-dashed border-forest-green/30 dark:border-accent-herb/30 text-forest-green dark:text-accent-herb font-bold rounded-lg hover:bg-forest-green/5 dark:hover:bg-accent-herb/5">+ Add Ingredient Group</button>
          </section>

          <section className="space-y-4">
             <h3 className="text-lg font-bold text-forest-green dark:text-accent-herb border-b border-border-thin dark:border-border-dark pb-2">Instructions</h3>
             <Droppable droppableId="instruction-sections" type="INSTRUCTION_SECTION">
               {(provided) => (
                 <div {...provided.droppableProps} ref={provided.innerRef} className="space-y-2">
                   {instructionBlocks.map((block, bIdx) => (
                     <Draggable key={block.id} draggableId={block.id} index={bIdx} {...({} as any)}>
                       {(provided, snapshot) => (
                         <div 
                           ref={provided.innerRef} 
                           {...provided.draggableProps}
                           className={`relative mb-6 last:mb-0 p-3 rounded-xl border transition-all ${snapshot.isDragging ? 'bg-bg-subtle dark:bg-card-dark shadow-2xl border-forest-green/20 dark:border-accent-herb/20 z-[160]' : 'border-transparent'}`}
                         >
                            <div className="flex items-center gap-2 mb-3">
                                <div {...provided.dragHandleProps} className="cursor-grab active:cursor-grabbing text-forest-green/30 dark:text-accent-herb/30 hover:text-forest-green dark:hover:text-accent-herb transition-colors shrink-0">
                                    <GripVertical size={20} />
                                </div>
                                <input type="text" value={block.name} onChange={e => updateInstructionBlockName(block.id, e.target.value)} placeholder={bIdx === 0 ? "Main Instructions" : "Section Name"} className="bg-transparent font-bold text-forest-green dark:text-accent-herb placeholder:text-forest-green/40 dark:placeholder:text-accent-herb/40 focus:outline-none w-full"/>
                                {instructionBlocks.length > 1 && <button type="button" onClick={() => removeInstructionBlock(block.id)} className="text-red-400 p-1"><Trash2 size={16}/></button>}
                            </div>
                            <Droppable droppableId={block.id} type="INSTRUCTION">
                              {(provided) => (
                                <div {...provided.droppableProps} ref={provided.innerRef} className="space-y-3">
                                  {block.steps.map((step, idx) => (
                                      <Draggable key={step.id} draggableId={step.id} index={idx} {...({} as any)}>
                                        {(provided, snapshot) => (
                                          <div 
                                            ref={provided.innerRef} 
                                            {...provided.draggableProps} 
                                            className={`flex gap-2 sm:gap-3 py-2 ${snapshot.isDragging ? 'bg-bg-subtle dark:bg-card-dark shadow-lg rounded-lg border-none z-50' : ''}`}
                                          >
                                              <div {...provided.dragHandleProps} className="cursor-grab active:cursor-grabbing text-text-secondary/40 hover:text-text-secondary transition-colors shrink-0 mt-2">
                                                  <GripVertical size={18} />
                                              </div>
                                              <div className={`size-6 rounded-full flex items-center justify-center text-xs font-bold mt-1 shrink-0 ${step.optional ? 'bg-blue-100 text-blue-600 dark:bg-blue-900/30 dark:text-blue-400 border border-blue-200 dark:border-blue-800' : 'bg-forest-green/10 dark:bg-accent-herb/10 text-forest-green dark:text-accent-herb'}`}>{idx + 1}</div>
                                              <div className="flex-1 space-y-2 min-w-0">
                                          <div className="flex gap-2 items-center">
                                             <input type="text" value={step.title || ''} onChange={e => updateStepInBlock(block.id, step.id, 'title', e.target.value)} placeholder="Title (Opt)" className="w-full p-1.5 rounded-md border border-border-thin dark:border-border-dark bg-bg-subtle dark:bg-card-dark/50 focus:ring-2 focus:ring-forest-green dark:focus:ring-accent-herb focus:outline-none text-sm font-bold text-text-main dark:text-white" />
                                             <div className="flex gap-1 shrink-0">
                                                 <button type="button" onClick={() => toggleStepTimer(block.id, step.id)} className={`p-1.5 rounded transition-colors ${step.timer !== undefined ? 'text-forest-green dark:text-accent-herb bg-forest-green/10 dark:bg-accent-herb/20' : 'text-gray-300 hover:text-forest-green dark:hover:text-accent-herb'}`} data-tooltip="Add Timer"><Clock size={16}/></button>
                                                 <button type="button" onClick={() => toggleStepTip(block.id, step.id)} className={`p-1.5 rounded transition-colors ${step.tip !== undefined ? 'text-yellow-500 bg-yellow-50 dark:bg-yellow-900/20' : 'text-gray-300 hover:text-yellow-400'}`} data-tooltip="Add Tip"><Lightbulb size={16}/></button>
                                                 <button type="button" onClick={() => toggleStepImage(block.id, step.id)} className={`p-1.5 rounded transition-colors ${step.image !== undefined ? 'text-purple-500 bg-purple-50 dark:bg-purple-900/20' : 'text-gray-300 hover:text-purple-400'}`} data-tooltip="Add Image"><ImageIcon size={16}/></button>
                                                 <button type="button" onClick={() => toggleStepOptional(block.id, step.id)} className={`p-1.5 rounded transition-colors ${step.optional ? 'text-blue-500 bg-blue-50 dark:bg-blue-900/20' : 'text-gray-300 hover:text-blue-400'}`} data-tooltip="Toggle Optional"><AlertCircle size={16}/></button>
                                                 <button type="button" onClick={() => removeStepFromBlock(block.id, step.id)} className="text-red-400 p-1.5 hover:bg-red-50 dark:hover:bg-red-900/10 rounded transition-colors"><Trash2 size={16}/></button>
                                             </div>
                                          </div>
                                          <textarea value={step.text || ''} onChange={e => updateStepInBlock(block.id, step.id, 'text', e.target.value)} placeholder="Step description..." rows={2} className="w-full p-2 rounded-md border border-border-thin dark:border-border-dark bg-bg-subtle dark:bg-card-dark/50 focus:ring-2 focus:ring-forest-green dark:focus:ring-accent-herb focus:outline-none text-sm text-text-main dark:text-white resize-none" />
                                          <div className="flex flex-wrap gap-2">
                                              {step.timer !== undefined && (
                                                  <div className="flex items-center gap-1 bg-forest-green/5 dark:bg-accent-herb/5 border border-forest-green/20 dark:border-accent-herb/20 rounded-md px-2 py-1">
                                                      <Clock size={12} className="text-forest-green dark:text-accent-herb"/>
                                                      <input type="number" value={step.timer} onChange={e => updateStepInBlock(block.id, step.id, 'timer', parseInt(e.target.value))} className="bg-transparent border-none p-0 text-xs w-12 text-center font-bold focus:ring-0 text-text-main dark:text-white" placeholder="Min" />
                                                      <span className="text-xs text-forest-green dark:text-accent-herb font-medium">min</span>
                                                  </div>
                                              )}
                                              {step.tip !== undefined && (
                                                  <div className="flex items-start gap-1 flex-1 min-w-0">
                                                      <textarea 
                                                          value={step.tip} 
                                                          onChange={e => updateStepInBlock(block.id, step.id, 'tip', e.target.value)} 
                                                          placeholder="Add a helpful tip..." 
                                                          rows={2}
                                                          className="w-full p-2 rounded border border-yellow-200 bg-yellow-50 dark:bg-yellow-900/10 dark:border-yellow-900/30 focus:border-yellow-400 text-xs text-text-main dark:text-white resize-none" 
                                                      />
                                                  </div>
                                              )}
                                             {step.image !== undefined && (
                                                 <div className="flex flex-col gap-2 w-full">
                                                     <div className="flex items-center gap-2 flex-1 min-w-0">
                                                         <input type="text" value={step.image} onChange={e => updateStepInBlock(block.id, step.id, 'image', e.target.value)} placeholder="Image URL..." className="w-full p-1.5 rounded border border-purple-200 bg-purple-50 dark:bg-purple-900/10 dark:border-purple-900/30 focus:border-purple-400 text-xs text-text-main dark:text-white" disabled={isUploading} />
                                                         <label className={`p-1.5 border border-purple-200 dark:border-purple-900/30 rounded cursor-pointer transition-colors flex items-center justify-center ${isUploading ? 'bg-purple-100 dark:bg-purple-900/20 cursor-not-allowed' : 'hover:bg-purple-100 dark:hover:bg-purple-900/20 bg-purple-50 dark:bg-purple-900/10'}`} data-tooltip="Upload Image">
                                                             <input type="file" accept="image/*" onChange={(e) => handleStepImageUpload(e, block.id, step.id)} className="hidden" disabled={isUploading} />
                                                             {isUploading ? <Loader className="animate-spin text-purple-500 dark:text-purple-400" size={16} /> : <Upload size={16} className="text-purple-500 dark:text-purple-400" />}
                                                         </label>
                                                         <label className={`p-1.5 border border-purple-200 dark:border-purple-900/30 rounded cursor-pointer transition-colors flex items-center justify-center ${isUploading ? 'bg-purple-100 dark:bg-purple-900/20 cursor-not-allowed' : 'hover:bg-purple-100 dark:hover:bg-purple-900/20 bg-purple-50 dark:bg-purple-900/10'}`} data-tooltip="Take Photo">
                                                             <input type="file" accept="image/*" capture="environment" onChange={(e) => handleStepImageUpload(e, block.id, step.id)} className="hidden" disabled={isUploading} />
                                                             {isUploading ? <Loader className="animate-spin text-purple-500 dark:text-purple-400" size={16} /> : <Camera size={16} className="text-purple-500 dark:text-purple-400" />}
                                                         </label>
                                                     </div>
                                                     {step.image && (
                                                         <div className="relative w-24 h-24 rounded-lg overflow-hidden border border-border-thin dark:border-border-dark mt-1">
                                                             <img src={db.resolveImageUrl(step.image)} alt="Step preview" className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                                                             <button 
                                                                 type="button" 
                                                                 onClick={() => updateStepInBlock(block.id, step.id, 'image', '')}
                                                                 className="absolute top-1 right-1 bg-black/50 hover:bg-black/70 text-white rounded-full p-1 transition-colors"
                                                             >
                                                                 <X size={12} />
                                                             </button>
                                                         </div>
                                                     )}
                                                 </div>
                                             )}
                                          </div>
                                       </div>
                                    </div>
                                   )}
                                 </Draggable>
                                  ))}
                                  {provided.placeholder}
                                  <button type="button" onClick={() => addStepToBlock(block.id)} className="text-sm font-bold text-forest-green dark:text-accent-herb flex items-center gap-1 hover:underline"><Plus size={16} /> Add Step</button>
                                </div>
                              )}
                            </Droppable>
                         </div>
                       )}
                     </Draggable>
                   ))}
                   {provided.placeholder}
                 </div>
               )}
             </Droppable>
             <button type="button" onClick={addInstructionBlock} className="w-full py-2 border-2 border-dashed border-forest-green/30 dark:border-accent-herb/30 text-forest-green dark:text-accent-herb font-bold rounded-lg hover:bg-forest-green/5 dark:hover:bg-accent-herb/5">+ Add Instruction Section</button>
          </section>

          <section className="space-y-4 pt-4 border-t border-border-thin dark:border-border-dark">
             <h3 className="text-lg font-bold text-forest-green dark:text-accent-herb">Nutrition & Storage</h3>
             <div className="grid grid-cols-4 gap-2">
                <div className="col-span-4 md:col-span-1">
                   <label className={LABEL_CLASS}>Calories</label>
                   <input type="number" value={getNumValue(formData.nutrition?.calories)} onChange={e => updateNested('nutrition', 'calories', e.target.value)} className={INPUT_CLASS} placeholder="kcal" />
                </div>
                {/* ... other macros ... */}
                <div className="col-span-4 md:col-span-1"><label className={LABEL_CLASS}>Protein (g)</label><input type="number" value={getNumValue(formData.nutrition?.protein)} onChange={e => updateNested('nutrition', 'protein', e.target.value)} className={INPUT_CLASS} placeholder="g" /></div>
                <div className="col-span-4 md:col-span-1"><label className={LABEL_CLASS}>Carbs (g)</label><input type="number" value={getNumValue(formData.nutrition?.carbs)} onChange={e => updateNested('nutrition', 'carbs', e.target.value)} className={INPUT_CLASS} placeholder="g" /></div>
                <div className="col-span-4 md:col-span-1"><label className={LABEL_CLASS}>Fat (g)</label><input type="number" value={getNumValue(formData.nutrition?.fat)} onChange={e => updateNested('nutrition', 'fat', e.target.value)} className={INPUT_CLASS} placeholder="g" /></div>
            </div>
            <div>
                <label className={LABEL_CLASS}>Storage & Reheating</label>
                <textarea value={formData.storageNotes || ''} onChange={e => handleChange('storageNotes', e.target.value)} rows={2} className={`${INPUT_CLASS} resize-none`} placeholder="e.g. Keeps for 3 days in fridge..." />
            </div>
          </section>

          <section className="space-y-4 pt-4 border-t border-border-thin dark:border-border-dark">
             <h3 className="text-lg font-bold text-forest-green dark:text-accent-herb">Attribution</h3>
             <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                 <div>
                     <label className={`${LABEL_CLASS} !flex items-center gap-2`}><User size={16} /> Added By</label>
                     <input type="text" value={formData.addedBy || ''} onChange={e => handleChange('addedBy', e.target.value)} className={INPUT_CLASS} placeholder="Your Name" />
                 </div>
                 <div>
                     <label className={`${LABEL_CLASS} !flex items-center gap-2`}><LinkIcon size={16} /> Source Name</label>
                     <input type="text" value={formData.source?.name || ''} onChange={e => updateNested('source', 'name', e.target.value)} className={INPUT_CLASS} placeholder="e.g. NYT Cooking" />
                 </div>
                 <div>
                     <label className={`${LABEL_CLASS} !flex items-center gap-2`}><LinkIcon size={16} /> Source URL</label>
                     <input type="text" value={formData.source?.url || ''} onChange={e => updateNested('source', 'url', e.target.value)} className={INPUT_CLASS} placeholder="https://..." />
                 </div>
             </div>
          </section>

          </DragDropContext>
        </div>
        <div className="p-4 border-t border-border-thin dark:border-border-dark flex flex-col sm:flex-row justify-between items-center gap-4 bg-white dark:bg-card-dark rounded-b-2xl">
          {/* Desktop-only icons in footer (bottom left) */}
          <div className="hidden sm:flex items-center gap-2">
              {!initialData && (
                  <button type="button" onClick={handleImportClick} className="p-2 text-text-secondary hover:text-forest-green dark:hover:text-accent-herb transition-colors" data-tooltip="Upload JSON File"><Upload size={20} /></button>
              )}
              {initialData?.id && onDelete && (
                  <button type="button" onClick={() => onDelete(initialData.id)} className="p-2 text-red-500 hover:text-red-600 transition-colors" data-tooltip="Delete Recipe"><Trash2 size={20} /></button>
              )}
              {initialData && (
                  <button type="button" onClick={handleCopyJson} className="p-2 text-text-secondary hover:text-forest-green dark:hover:text-accent-herb transition-colors" data-tooltip="Copy Recipe JSON"><Copy size={20} /></button>
              )}
          </div>

          <div className="flex flex-col sm:flex-row gap-4 sm:items-center w-full sm:w-auto ml-auto">
              <div className="flex gap-3 w-full sm:w-auto">
                <button type="button" onClick={onClose} className="flex-1 sm:flex-none px-5 py-2 rounded-lg border border-border-thin dark:border-border-dark hover:bg-bg-subtle dark:hover:bg-white/5 transition-colors">Cancel</button>
                <button type="submit" disabled={isUploading || isSaving} className="flex-1 sm:flex-none px-5 py-2 rounded-lg bg-forest-green dark:bg-accent-herb text-white font-bold flex items-center justify-center gap-2 disabled:opacity-50 shadow-lg shadow-black/10 hover:shadow-black/20 transition-all">
                    {isSaving ? <Loader size={18} className="animate-spin"/> : <Save size={18} />} 
                    Save
                </button>
              </div>
          </div>
        </div>
        <input type="file" ref={fileInputRef} onChange={handleFileImport} className="hidden" accept=".json" />
        
        {/* JSON/Text Paste Modal */}
        {showJsonModal && (
            <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm" onClick={() => setShowJsonModal(false)}>
                <div className="bg-white dark:bg-card-dark p-6 rounded-2xl w-full max-w-lg shadow-2xl border border-border-thin dark:border-border-dark flex flex-col gap-4" onClick={e => e.stopPropagation()}>
                    <h3 className="text-lg font-bold text-text-main dark:text-white">Paste Recipe Data</h3>
                    <p className="text-xs text-text-secondary">Paste JSON object or copied recipe text (with "Ingredients" and "Instructions" headers).</p>
                    <textarea 
                        value={jsonText}
                        onChange={e => setJsonText(e.target.value)}
                        className="w-full h-64 p-3 rounded-lg bg-bg-subtle dark:bg-white/10 border border-border-thin dark:border-border-dark font-mono text-xs resize-none focus:ring-2 focus:ring-forest-green dark:focus:ring-accent-herb outline-none text-text-main dark:text-white"
                        placeholder='Paste content here...'
                        autoFocus
                    />
                    <div className="flex justify-end gap-3">
                        <button onClick={() => setShowJsonModal(false)} className="px-4 py-2 rounded-lg text-text-secondary hover:bg-bg-subtle dark:hover:bg-white/5">Cancel</button>
                        <button onClick={handleTextImport} className="px-4 py-2 bg-forest-green dark:bg-accent-herb text-white dark:text-black rounded-lg font-bold hover:opacity-90 transition-opacity">Import</button>
                    </div>
                </div>
            </div>
        )}
      </form>

      {/* Toast Notification */}
      {toast.visible && (
          <div className={`fixed bottom-4 right-4 z-[200] px-4 py-3 rounded-lg shadow-xl text-white text-sm font-bold flex items-center gap-2 animate-in fade-in slide-in-from-bottom-4 duration-300 ${toast.type === 'error' ? 'bg-red-500' : 'bg-gray-900 dark:bg-white dark:text-black'}`}>
              {toast.type === 'error' ? <AlertCircle size={16} /> : <Check size={16} />}
              {toast.message}
          </div>
      )}

    </div>
  );
};
export default RecipeForm;
