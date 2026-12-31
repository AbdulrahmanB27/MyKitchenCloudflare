
import React, { useState, useEffect, useRef } from 'react';
import { Recipe, Instruction, Ingredient } from '../types';
import { Lightbulb, Edit, Save, Timer, Play, Pause, RotateCcw, ChevronUp, ChevronDown, Bell, CookingPot, Mic, MicOff, ArrowLeft, ArrowRight, Check, CheckCircle, Maximize, Menu, Minimize, PanelLeftClose, X } from 'lucide-react';
import { formatFraction } from '../utils/format';
import * as db from '../services/db';
import { addTime, getTimers, pauseTimer, removeTimer, startTimer, TimerSpec, useTimers } from '../services/timers';
import { formatTimer, getRingTime, getShownSeconds, isDone, parseDurationSeconds } from '../utils/timers';
import TimerBar from './TimerBar';
import Checkbox from './Checkbox';
import Dialog from './Dialog';

interface CookModeProps {
  recipe: Recipe;
  onClose: () => void;
  scalingFactor?: number;
  showToast?: (message: string, type?: 'success' | 'error') => void;
  showAlert?: (title: string, message: string) => void;
  showConfirm?: (title: string, message: string, onConfirm: () => void) => void;
  enableExperimentalVoice?: boolean;
}

const CookMode: React.FC<CookModeProps> = ({ recipe, onClose, scalingFactor = 1, showToast, showAlert, showConfirm, enableExperimentalVoice }) => {
  const [currentStep, setCurrentStep] = useState(0);
  
  // Sidebar Tabs State
  const [activeTab, setActiveTab] = useState<'steps' | 'ingredients' | 'swaps' | 'tips' | 'tools'>('ingredients');
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [checkedIngredients, setCheckedIngredients] = useState<Set<string>>(new Set());
  
  const { timers, now } = useTimers();

  // User Notes/Mistakes (Stored locally)
  const [userNotes, setUserNotes] = useState<Record<string, string>>({});
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');

  const wakeLockRef = useRef<WakeLockSentinel | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isSpeechSupported, setIsSpeechSupported] = useState(false);

  const speakText = (text: string) => {
      if (!window.speechSynthesis) return;
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      window.speechSynthesis.speak(utterance);
  };

  // Helper to extract text from Instruction or String
  const getStepText = (inst: string | Instruction) => typeof inst === 'string' ? inst : inst.text;
  const getStepTitle = (inst: string | Instruction) => typeof inst === 'string' ? null : inst.title;
  const getStepTimer = (inst: string | Instruction) => typeof inst === 'string' ? null : inst.timer;
  const getStepTip = (inst: string | Instruction) => typeof inst === 'string' ? null : inst.tip;
  const getStepOptional = (inst: string | Instruction) => typeof inst === 'string' ? false : inst.optional;
  const getStepId = (inst: string | Instruction, index: number) => (typeof inst !== 'string' && inst.id) || `step-${index}`;
  const getStepImage = (inst: string | Instruction) => typeof inst === 'string' ? null : inst.image;

  // Combine main and component ingredients for flat list with headers
  const allIngredients = React.useMemo(() => {
      const formatIng = (ing: Ingredient | string) => {
          if (typeof ing === 'string') return ing;
          const baseAmt = Number(ing.amount ?? (ing as any).quantity ?? 0) || 0;
          const itemName = ing.item || (ing as any).name || '';
          const amt = baseAmt * scalingFactor;
          return `${formatFraction(amt) || ''} ${ing.unit || ''} ${itemName} ${ing.notes ? `(${ing.notes})` : ''}`.replace(/\s+/g, ' ').trim();
      };

      const list: { txt: string, id: string, group: string, sub?: string }[] = [];

      // 1. Main Ingredients (optionally sectioned)
      recipe.ingredients.forEach((ing, i) => {
          list.push({ txt: formatIng(ing), id: `main-${i}`, group: ing.section || 'Main', sub: ing.substitution });
      });

      // 2. Legacy Components
      recipe.components?.forEach((comp, ci) => {
          comp.ingredients.forEach((ing, i) => {
              list.push({ txt: formatIng(ing), id: `comp-${ci}-${i}`, group: comp.label, sub: ing.substitution });
          });
      });
      return list;
  }, [recipe, scalingFactor]);

  // Combine instructions
  const allSteps = React.useMemo(() => {
      const steps: { 
          id: string,
          txt: string, 
          title?: string | null, 
          timer?: number | null, 
          tip?: string | null, 
          optional?: boolean, 
          image?: string | null,
          group: string 
      }[] = [];

      // 1. Main Instructions (optionally sectioned)
      recipe.instructions.forEach((inst, i) => {
          steps.push({ 
              id: getStepId(inst, i),
              txt: getStepText(inst), 
              title: getStepTitle(inst),
              timer: getStepTimer(inst),
              tip: getStepTip(inst),
              optional: getStepOptional(inst),
              image: getStepImage(inst),
              group: (typeof inst !== 'string' && inst.section) ? inst.section : 'Main' 
          });
      });
      
      // 2. Legacy Components
      recipe.components?.forEach((comp, ci) => {
          comp.instructions.forEach((inst, i) => {
              const baseId = `comp-${ci}-${i}`; // Fallback if no ID on instruction object
              steps.push({ 
                  id: (typeof inst === 'object' && inst.id) || baseId,
                  txt: getStepText(inst), 
                  title: getStepTitle(inst),
                  timer: getStepTimer(inst),
                  tip: getStepTip(inst),
                  optional: getStepOptional(inst),
                  image: getStepImage(inst),
                  group: comp.label 
              });
          });
      });
      return steps;
  }, [recipe]);

  const isFinished = currentStep >= allSteps.length;
  const currentStepData = !isFinished ? allSteps[currentStep] : null;

  // Open on the step whose timer is running, for example after a reload or a tap on the timer
  useEffect(() => {
      const running = getTimers().find(t => t.recipeId === recipe.id && t.startedAt !== null);
      const step = running ? allSteps.findIndex(s => `${recipe.id}:${s.id}` === running.id) : -1;
      if (step > 0) setCurrentStep(step);
  }, [recipe.id]);

  // --- Step Timer ---
  // The step's own timer, or the first length of time its text mentions, or a stopwatch
  const getTimerSpec = (index: number): TimerSpec => {
      const step = allSteps[index];
      const duration = step.timer ? step.timer * 60 : parseDurationSeconds(step.txt);
      return {
          id: `${recipe.id}:${step.id}`,
          recipeId: recipe.id,
          title: recipe.name,
          label: step.title || `Step ${index + 1}`,
          countsDown: duration > 0,
          duration
      };
  };
  const timerSpec = currentStepData ? getTimerSpec(currentStep) : null;
  const timer = (timerSpec && timers.find(t => t.id === timerSpec.id)) || (timerSpec && { ...timerSpec, elapsed: 0, startedAt: null, hasRung: false });
  const isTimerRunning = !!timer && timer.startedAt !== null;
  const isTimerDone = !!timer && isDone(timer, now);
  const isTimerStarted = !!timer && timers.includes(timer);
  const ringTime = timer && getRingTime(timer);

  // --- Effects ---

  // --- Voice Commands State & Logic ---
  const [isListening, setIsListening] = useState(false);
  const [lastCommand, setLastCommand] = useState<string | null>(null);
  const recognitionRef = useRef<any>(null);
  const isListeningRef = useRef(false);

  const stateRef = useRef({ currentStep, allSteps, isFinished, allIngredients, timerSpec });

  useEffect(() => {
      stateRef.current = { currentStep, allSteps, isFinished, allIngredients, timerSpec };
  });

  const initRecognition = () => {
      if (recognitionRef.current) return recognitionRef.current;

      const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      if (!SpeechRecognition) return null;

      const recognition = new SpeechRecognition();
      recognition.continuous = true;
      recognition.interimResults = false;
      recognition.lang = 'en-US';

      recognition.onresult = (event: any) => {
          const lastResultIndex = event.results.length - 1;
          const command = event.results[lastResultIndex][0].transcript.trim().toLowerCase();
          
          setLastCommand(command);
          setTimeout(() => setLastCommand(null), 3000);

          // Use stateRef to get latest values in the callback
          const { allSteps, allIngredients, timerSpec } = stateRef.current;

          // Navigation
          if (command.includes('next') || command.includes('forward') || command.includes('advance') || command.includes('proceed')) {
              setCurrentStep(c => Math.min(allSteps.length, c + 1));
          } else if (command.includes('back') || command.includes('previous') || command.includes('return') || command.includes('backward')) {
              setCurrentStep(c => Math.max(0, c - 1));
          } 
          // Timer controls
          else if (command.includes('pause') || command.includes('stop') || command.includes('hold')) {
              if (timerSpec) pauseTimer(timerSpec.id);
          } else if (command.includes('reset timer') || command.includes('restart timer')) {
              if (timerSpec) removeTimer(timerSpec.id);
          } else if (command.includes('start') || command.includes('resume') || command.includes('go')) {
              if (timerSpec) startTimer(timerSpec);
          }
          // Reading
          else if (command.includes('read step') || command.includes('read instruction') || command.includes('read that') || command.includes('say it')) {
              const { currentStep, isFinished } = stateRef.current;
              if (!isFinished) {
                  const stepTxt = allSteps[currentStep]?.txt;
                  if (stepTxt) speakText(stepTxt);
              }
          } else if (command.includes('read ingredients') || command.includes('what ingredients')) {
              const ings = allIngredients.map(i => i.txt).join('. ');
              speakText("Ingredients are: " + ings);
          } 
          // Advanced Timer
          else if (command.includes('add') && (command.includes('minute') || command.includes('min'))) {
              const minsMatch = command.match(/(\d+)/);
              if (minsMatch) {
                  const mins = parseInt(minsMatch[1], 10);
                  if (timerSpec) addTime(timerSpec, mins * 60);
                  speakText(`Added ${mins} minutes`);
              }
          } else if (command.includes('timer') && command.match(/(\d+)/)) {
              const minsMatch = command.match(/(\d+)/);
              if (minsMatch) {
                  const mins = parseInt(minsMatch[1], 10);
                  startTimer({ id: `spoken:${Date.now()}`, recipeId: recipe.id, title: recipe.name, label: `${mins} minute timer`, countsDown: true, duration: mins * 60 });
                  speakText(`Started a ${mins} minute timer`);
              }
          }
      };

      recognition.onerror = (e: any) => {
          console.warn('Speech Rec Error:', e.error);
          if (e.error === 'not-allowed') {
              setIsListening(false);
              if (showToast) showToast("Microphone permission denied.", 'error');
              else if (showAlert) showAlert("Error", "Microphone permission denied.");
          }
      };

      recognition.onend = () => {
          if (isListeningRef.current) {
              try { recognitionRef.current?.start(); } catch(e) {}
          }
      };

      recognitionRef.current = recognition;
      return recognition;
  };

  useEffect(() => {
      isListeningRef.current = isListening;
      if (isListening) {
          const recognition = initRecognition();
          if (recognition) {
              try { recognition.start(); } catch(e) { console.error("Recognition start failed", e); }
          }
      } else if (recognitionRef.current) {
          try { recognitionRef.current.stop(); } catch(e) {}
      }
  }, [isListening]);

  useEffect(() => {
    // Only check for feature support on mount, don't initialize the engine
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    setIsSpeechSupported(!!SpeechRecognition);

    return () => {
        if (recognitionRef.current) {
            recognitionRef.current.onend = null;
            try { recognitionRef.current.stop(); } catch(e) {}
        }
    };
  }, []);

  // --- Wake Lock ---
  useEffect(() => {
    const requestWakeLock = async () => {
      if ('wakeLock' in navigator && document.visibilityState === 'visible') {
        try {
          wakeLockRef.current = await navigator.wakeLock.request('screen');
          wakeLockRef.current.addEventListener('release', () => {
            wakeLockRef.current = null;
          });
        } catch (err) {
          console.error('Wake Lock request failed:', err);
        }
      }
    };

    requestWakeLock();

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        requestWakeLock();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (wakeLockRef.current) {
        wakeLockRef.current.release().catch(() => {});
      }
    };
  }, []);

  // --- Load Notes ---
  useEffect(() => {
    const savedNotes = db.safeGetItem(`user_mistakes_${recipe.id}`);
    if (savedNotes) {
        try {
            setUserNotes(JSON.parse(savedNotes));
        } catch (e) {}
    }
  }, [recipe.id]);

  // --- Handlers ---

  const saveNote = (stepId: string) => {
      const updated = { ...userNotes, [stepId]: noteDraft };
      if (!noteDraft.trim()) delete updated[stepId]; // Remove empty
      setUserNotes(updated);
      db.safeSetItem(`user_mistakes_${recipe.id}`, JSON.stringify(updated));
      setEditingNoteId(null);
  };

  const startEditingNote = (stepId: string) => {
      setNoteDraft(userNotes[stepId] || '');
      setEditingNoteId(stepId);
  };

  const toggleFullscreen = () => {
      if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(console.error);
      else if (document.exitFullscreen) document.exitFullscreen();
  };

  useEffect(() => {
      const h = () => setIsFullscreen(!!document.fullscreenElement);
      document.addEventListener('fullscreenchange', h);
      return () => document.removeEventListener('fullscreenchange', h);
  }, []);

  const toggleIngredient = (id: string) => {
    const next = new Set(checkedIngredients);
    if(next.has(id)) next.delete(id); else next.add(id);
    setCheckedIngredients(next);
  };

  // --- Render ---

  const progress = isFinished ? 100 : ((currentStep + 1) / allSteps.length) * 100;

  // Filter lists for sidebar
  const swapsList = allIngredients.filter(i => !!i.sub);
  const tipsList = allSteps.filter(s => !!s.tip).map(s => s.tip!);

  return (
    <Dialog label={`Cooking ${recipe.name}`} onClose={() => isSidebarOpen ? setIsSidebarOpen(false) : onClose()} className="fixed inset-0 z-[110] bg-bg-white dark:bg-bg-dark text-text-main dark:text-white font-display overflow-hidden flex flex-col">
      
      {/* Header */}
      <header className="flex-none flex items-center justify-between border-b border-border-thin dark:border-border-dark px-4 py-3 bg-white dark:bg-card-dark z-10">
        <div className="flex items-center gap-3 min-w-0">
            <button onClick={onClose} aria-label="Leave cook mode" data-tooltip="Exit Cook Mode" className="p-2 rounded-full hover:bg-gray-100 dark:hover:bg-white/10"><X size={24} /></button>
            <div className="min-w-0">
                <h2 className="text-sm font-bold opacity-70 uppercase tracking-wider truncate">{recipe.name}</h2>
                <div className="flex items-center gap-2 text-xs">
                    {isFinished ? (
                         <span className="font-bold text-forest-green dark:text-accent-herb">Complete</span>
                    ) : (
                        <>
                            <span className="font-bold">{currentStepData?.group}</span>
                            <span>•</span>
                            <span>Step {currentStep + 1} of {allSteps.length}</span>
                        </>
                    )}
                </div>
            </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
            {enableExperimentalVoice && (
                <>
                    {isSpeechSupported ? (
                        <div className="relative flex items-center">
                            {lastCommand && (
                                <div className="absolute right-full mr-2 px-3 py-1 bg-forest-green/10 dark:bg-accent-herb/10 border border-forest-green/20 dark:border-accent-herb/20 rounded-lg text-[10px] font-bold text-forest-green dark:text-accent-herb whitespace-nowrap animate-in fade-in slide-in-from-right-2 duration-300">
                                    Hearing: "{lastCommand}"
                                </div>
                            )}
                            <div className="flex flex-col items-center">
                                <button 
                                    onClick={() => setIsListening(!isListening)} 
                                    className={`p-2 rounded-full transition-colors ${isListening ? 'bg-red-500 text-white animate-pulse shadow-md shadow-red-500/30' : 'hover:bg-gray-100 dark:hover:bg-white/10 text-text-main dark:text-white'}`}
                                    data-tooltip={isListening ? "Listening for commands..." : "Enable Voice Commands"}
                                >
                                    {isListening ? <Mic size={20} /> : <MicOff size={20} />}
                                </button>
                                <span className="text-[7px] font-bold text-forest-green/60 dark:text-accent-herb/60 uppercase -mt-1 tracking-tighter">Exp</span>
                            </div>
                        </div>
                    ) : (
                        <button 
                            onClick={() => {
                                if (showToast) showToast("Voice commands are not supported on this browser/device. Try opening the web app directly in Chrome.", 'error');
                                else if (showAlert) showAlert("Not Supported", "Voice commands are not supported on this browser/device. Try opening the web app directly in Chrome.");
                            }} 
                            className="p-2 rounded-full text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition-colors"
                            data-tooltip="Voice Commands Not Supported"
                        >
                            <MicOff size={20} className="opacity-50" />
                        </button>
                    )}
                </>
            )}
            <button onClick={toggleFullscreen} aria-label={isFullscreen ? 'Leave full screen' : 'Full screen'} data-tooltip={isFullscreen ? "Exit Fullscreen" : "Fullscreen"} className="p-2 rounded-full hover:bg-gray-100 dark:hover:bg-white/10 text-text-main dark:text-white">
                {isFullscreen ? <Minimize size={24} /> : <Maximize size={24} />}
            </button>
            {/* Sidebar Toggle */}
            <button onClick={() => setIsSidebarOpen(!isSidebarOpen)} aria-label="Ingredients and steps" data-tooltip={isSidebarOpen ? "Hide Ingredients" : "Show Ingredients"} aria-expanded={isSidebarOpen} className={`p-2 rounded-lg transition-colors ${isSidebarOpen ? 'bg-forest-green dark:bg-accent-herb text-white dark:text-black' : 'bg-gray-100 dark:bg-white/10 text-text-main dark:text-white hover:bg-gray-200 dark:hover:bg-white/20'}`}>
                {isSidebarOpen ? <PanelLeftClose size={24} /> : <Menu size={24} />}
            </button>
        </div>
      </header>

      {/* Main Container - Flex Row to Allow Sidebar Push */}
      <div className="flex-1 flex overflow-hidden relative">
        
        {/* On a phone the sidebar lies over the step, from tablets up it pushes the content */}
        {isSidebarOpen && <div className="md:hidden absolute inset-0 z-30 bg-black/50" onClick={() => setIsSidebarOpen(false)}></div>}
        <aside 
            inert={!isSidebarOpen}
            className={`
                bg-white dark:bg-card-dark border-r border-border-thin dark:border-border-dark flex flex-col 
                transition-[width] duration-300 ease-in-out overflow-hidden
                max-md:absolute max-md:inset-y-0 max-md:left-0 max-md:z-40 max-md:shadow-2xl max-w-[88vw]
                ${isSidebarOpen ? 'w-80' : 'w-0 border-r-0'}
            `}
        >
            <div className="w-80 max-w-[88vw] h-full flex flex-col">
                <div className="flex border-b border-border-thin dark:border-border-dark overflow-x-auto no-scrollbar flex-none">
                    <button onClick={() => setActiveTab('ingredients')} className={`flex-1 min-w-[80px] py-3 text-sm font-bold border-b-2 ${activeTab === 'ingredients' ? 'border-forest-green dark:border-accent-herb text-forest-green dark:text-accent-herb' : 'border-transparent text-text-secondary'}`}>Prep</button>
                    <button onClick={() => setActiveTab('steps')} className={`flex-1 min-w-[60px] py-3 text-sm font-bold border-b-2 ${activeTab === 'steps' ? 'border-forest-green dark:border-accent-herb text-forest-green dark:text-accent-herb' : 'border-transparent text-text-secondary'}`}>Steps</button>
                    <button onClick={() => setActiveTab('tools')} className={`flex-1 min-w-[60px] py-3 text-sm font-bold border-b-2 ${activeTab === 'tools' ? 'border-forest-green dark:border-accent-herb text-forest-green dark:text-accent-herb' : 'border-transparent text-text-secondary'}`}>Tools</button>
                    <button onClick={() => setActiveTab('swaps')} className={`flex-1 min-w-[60px] py-3 text-sm font-bold border-b-2 ${activeTab === 'swaps' ? 'border-forest-green dark:border-accent-herb text-forest-green dark:text-accent-herb' : 'border-transparent text-text-secondary'}`}>Swaps</button>
                    <button onClick={() => setActiveTab('tips')} className={`flex-1 min-w-[50px] py-3 text-sm font-bold border-b-2 ${activeTab === 'tips' ? 'border-forest-green dark:border-accent-herb text-forest-green dark:text-accent-herb' : 'border-transparent text-text-secondary'}`}>Tips</button>
                </div>
                
                <div className="flex-1 overflow-y-auto p-4 custom-scrollbar">
                    {activeTab === 'steps' && (
                        <div className="space-y-2">
                            {allSteps.map((step, index) => (
                                <button 
                                    key={index} 
                                    onClick={() => {
                                        setCurrentStep(index);
                                        if (window.matchMedia('(max-width: 767px)').matches) setIsSidebarOpen(false); // It covers the step
                                    }}
                                    className={`w-full text-left p-3 rounded-lg text-sm transition-colors flex gap-3 group ${index === currentStep && !isFinished ? 'bg-forest-green/5 dark:bg-accent-herb/10 text-forest-green dark:text-accent-herb border border-forest-green/10 dark:border-accent-herb/20' : 'hover:bg-gray-100 dark:hover:bg-white/5 border border-transparent'}`}
                                >
                                    <span className={`flex-none size-6 rounded-full flex items-center justify-center text-xs font-bold transition-colors ${index === currentStep && !isFinished ? 'bg-forest-green dark:bg-accent-herb text-white dark:text-black' : 'bg-bg-subtle dark:bg-white/10 text-gray-500 group-hover:bg-gray-300 dark:group-hover:bg-gray-600'}`}>
                                        {index + 1}
                                    </span>
                                    <div className="flex-1">
                                        {step.group !== 'Main' && <span className="text-[10px] uppercase text-text-secondary font-bold block mb-0.5">{step.group}</span>}
                                        {step.title && <span className="block text-xs font-bold uppercase opacity-80 mb-0.5">{step.title}</span>}
                                        <span className={`line-clamp-2 leading-relaxed ${index === currentStep && !isFinished ? 'font-medium' : 'text-text-main dark:text-gray-300'}`}>
                                            {step.txt}
                                        </span>
                                    </div>
                                </button>
                            ))}
                        </div>
                    )}
                    {activeTab === 'ingredients' && (
                        <div className="space-y-4">
                            {allIngredients.map((ing) => (
                                <div key={ing.id} className="flex gap-3 items-start group cursor-pointer" onClick={() => toggleIngredient(ing.id)}>
                                    <Checkbox checked={checkedIngredients.has(ing.id)} onChange={() => toggleIngredient(ing.id)} ariaLabel={ing.txt} />
                                    <div>
                                        <span className={`text-sm block ${checkedIngredients.has(ing.id) ? 'line-through opacity-50' : ''}`}>{ing.txt}</span>
                                        {ing.group !== 'Main' && <span className="text-[10px] uppercase text-text-secondary font-bold">{ing.group}</span>}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                    {activeTab === 'tools' && (
                        <div className="space-y-3">
                             <h4 className="text-xs font-bold uppercase text-text-secondary">Required Equipment</h4>
                             {recipe.cookware && recipe.cookware.length > 0 ? (
                                 <div className="flex flex-col gap-2">
                                     {recipe.cookware.map((tool, i) => (
                                         <div key={i} className="flex items-center gap-2 p-2 bg-gray-50 dark:bg-white/5 rounded border border-border-thin dark:border-border-dark">
                                             <CookingPot size={16} className="text-forest-green dark:text-accent-herb" />
                                             <span className="text-sm font-medium">{tool}</span>
                                         </div>
                                     ))}
                                 </div>
                             ) : (
                                 <p className="text-sm text-text-secondary italic">No specific tools listed.</p>
                             )}
                        </div>
                    )}
                    {activeTab === 'swaps' && (
                        <div className="space-y-3">
                            {swapsList.map((ing, i) => (
                                <div key={i} className="p-3 bg-green-50 dark:bg-green-900/20 rounded-lg">
                                    <p className="text-xs font-bold text-green-800 dark:text-green-300 uppercase mb-1">{ing.txt.split(' ').slice(2).join(' ')}</p>
                                    <p className="text-sm text-green-900 dark:text-green-100 break-words min-w-0">{ing.sub}</p>
                                </div>
                            ))}
                            {swapsList.length === 0 && <p className="text-sm text-text-secondary">No substitutions available.</p>}
                        </div>
                    )}
                    {activeTab === 'tips' && (
                        <div className="space-y-4">
                            {tipsList.map((tip, i) => (
                                <div key={i} className="flex gap-2">
                                    <Lightbulb size={16} className="text-yellow-600 shrink-0 mt-0.5" />
                                    <p className="text-sm whitespace-pre-wrap flex-1 min-w-0 break-words">{tip}</p>
                                </div>
                            ))}
                            {tipsList.length === 0 && <p className="text-sm text-text-secondary">No tips for specific steps.</p>}
                        </div>
                    )}
                </div>
                
            </div>
        </aside>

        {/* Content Column - Steps & Footer */}
        <main className="flex-1 flex flex-col min-w-0 overflow-hidden relative">
            <div className="flex-1 overflow-y-auto p-6 md:p-12 flex flex-col items-center w-full custom-scrollbar">
                <div className="w-full max-w-3xl flex-1 flex flex-col justify-center min-h-[50vh]">
                    {isFinished ? (
                        <div className="text-center space-y-6 animate-in zoom-in duration-300">
                            <div className="inline-flex items-center justify-center p-6 bg-green-100 dark:bg-green-900/30 text-green-600 dark:text-green-400 rounded-full mb-4">
                                <CheckCircle size={60} />
                            </div>
                            <h1 className="text-3xl md:text-4xl font-bold">All Done!</h1>
                            <p className="text-lg text-text-secondary max-w-md mx-auto">You've completed this recipe. Bon appétit!</p>
                            <button onClick={onClose} className="px-8 py-3 bg-forest-green dark:bg-accent-herb text-white dark:text-black rounded-xl font-bold text-lg hover:scale-105 transition-transform shadow-lg shadow-black/10">
                                Exit Cook Mode
                            </button>
                        </div>
                    ) : (
                        <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-300" key={currentStep}>
                            {/* Step Text */}
                            <div className="space-y-4">
                                {currentStepData?.group !== 'Main' && (
                                    <span className="inline-block px-3 py-1 bg-white dark:bg-white/10 rounded-full text-xs font-bold uppercase tracking-wider text-text-secondary border border-border-thin dark:border-gray-600">
                                        {currentStepData?.group}
                                    </span>
                                )}
                                {currentStepData?.title && (
                                    <h2 className="text-2xl font-bold text-forest-green dark:text-accent-herb">{currentStepData.title}</h2>
                                )}
                                <p className="text-2xl md:text-4xl font-medium leading-relaxed md:leading-snug break-words min-w-0">
                                    {currentStepData?.txt}
                                </p>
                                {currentStepData?.image && (
                                    <div className="mt-6 rounded-2xl overflow-hidden border-2 border-border-thin dark:border-border-dark shadow-lg max-w-2xl mx-auto">
                                        <img src={db.resolveImageUrl(currentStepData.image)} alt="Step image" className="w-full h-auto object-cover max-h-[400px]" referrerPolicy="no-referrer" />
                                    </div>
                                )}
                            </div>

                            {/* Timer Section */}
                            <div className="flex justify-center w-full my-6">
                                {timer && timerSpec && (timer.duration > 0 || isTimerStarted) ? (
                                    <div role="group" aria-label={`Timer for ${timerSpec.label}`} className="flex items-center gap-3 p-2 pr-4 bg-white dark:bg-card-dark border border-border-thin dark:border-border-dark rounded-full shadow-lg shadow-black/5 max-w-fit animate-in fade-in zoom-in-95">
                                         {/* Play/Pause */}
                                         <button 
                                            onClick={() => isTimerDone ? removeTimer(timer.id) : isTimerRunning ? pauseTimer(timer.id) : startTimer(timerSpec)}
                                            aria-label={isTimerDone ? 'Stop timer' : isTimerRunning ? 'Pause timer' : 'Start timer'}
                                            className={`size-12 rounded-full flex items-center justify-center transition-all ${
                                                isTimerDone ? 'bg-red-500 text-white animate-pulse' : 
                                                isTimerRunning ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-400' : 'bg-forest-green dark:bg-accent-herb text-white dark:text-black hover:scale-105 shadow-md'
                                            }`}
                                        >
                                            {isTimerDone ? <Bell fill="currentColor" size={18} /> : isTimerRunning ? <Pause fill="currentColor" size={18} /> : <Play fill="currentColor" size={18} className="ml-0.5" />}
                                        </button>

                                        {/* Time Info */}
                                        <div className="flex flex-col min-w-[80px]">
                                             <div className="flex items-baseline gap-1.5">
                                                <span className={`text-xl font-mono font-bold leading-none tracking-tight ${isTimerDone ? 'text-red-600 dark:text-red-400' : 'text-text-main dark:text-white'}`}>
                                                    {formatTimer(getShownSeconds(timer, now))}
                                                </span>
                                                {timer.duration > 0 && (
                                                     <span className="text-sm font-medium text-text-secondary opacity-80">
                                                         / {formatTimer(timer.duration)}
                                                     </span>
                                                )}
                                             </div>
                                             {/* Ring Time / Status */}
                                             <div className="flex items-center gap-1 text-[11px] font-bold text-text-secondary dark:text-text-secondary-dark" aria-live="polite">
                                                 {isTimerDone ? <span className="text-red-600 dark:text-red-400">Timer done!</span>
                                                     : ringTime ? <><Bell size={10} /> Rings at {new Date(ringTime).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</>
                                                     : isTimerRunning ? 'Counting up' : isTimerStarted ? 'Paused' : 'Ready'}
                                             </div>
                                        </div>

                                        {/* Adjusters */}
                                        <div className="flex flex-col gap-0.5 border-l border-border-thin dark:border-border-dark pl-2">
                                            <button onClick={() => addTime(timerSpec, 60)} aria-label="Add a minute" className="px-2 py-1 hover:bg-gray-100 dark:hover:bg-white/10 rounded text-text-secondary hover:text-forest-green dark:hover:text-accent-herb transition-colors"><ChevronUp size={16} /></button>
                                            <button onClick={() => addTime(timerSpec, -60)} aria-label="Take off a minute" className="px-2 py-1 hover:bg-gray-100 dark:hover:bg-white/10 rounded text-text-secondary hover:text-forest-green dark:hover:text-accent-herb transition-colors"><ChevronDown size={16} /></button>
                                        </div>

                                        {/* Reset */}
                                        <button 
                                            onClick={() => removeTimer(timer.id)} 
                                            className="ml-1 p-2 rounded-full hover:bg-gray-100 dark:hover:bg-white/10 text-text-secondary hover:text-red-500 transition-colors"
                                            title="Reset Timer"
                                            aria-label="Reset timer"
                                        >
                                            <RotateCcw size={16} />
                                        </button>
                                    </div>
                                ) : timerSpec && (
                                    /* Start Stopwatch Button */
                                    <button 
                                        onClick={() => startTimer(timerSpec)}
                                        className="flex items-center gap-2 px-6 py-3 rounded-full bg-white dark:bg-card-dark border border-border-thin dark:border-border-dark shadow-sm hover:border-forest-green/50 dark:hover:border-accent-herb/50 transition-all text-text-secondary hover:text-forest-green dark:hover:text-accent-herb group"
                                    >
                                        <div className="p-1.5 bg-gray-100 dark:bg-white/5 rounded-full group-hover:bg-forest-green/10 dark:group-hover:bg-accent-herb/10 transition-colors">
                                             <Timer size={18} />
                                        </div>
                                        <span className="font-bold text-sm">Start Stopwatch</span>
                                    </button>
                                )}
                            </div>

                            {/* Step Tip */}
                            {currentStepData?.tip && (
                                <div className="flex items-start gap-3 p-4 bg-yellow-50 dark:bg-yellow-900/10 border border-yellow-200 dark:border-yellow-900/30 rounded-xl max-w-md w-full mx-auto">
                                    <Lightbulb className="text-yellow-600 shrink-0" />
                                    <p className="text-sm text-yellow-900 dark:text-yellow-100 whitespace-pre-wrap flex-1 min-w-0 break-words">{currentStepData.tip}</p>
                                </div>
                            )}

                            {/* Notes Section */}
                            <div className="mt-8 pt-6 border-t border-border-thin dark:border-border-dark">
                                {editingNoteId === currentStepData?.id ? (
                                    <div className="flex gap-2 items-start animate-in fade-in slide-in-from-bottom-2">
                                        <textarea aria-label="Note for this step" 
                                            className="flex-1 p-3 rounded-lg bg-white dark:bg-white/5 border border-border-thin dark:border-gray-600 focus:ring-2 focus:ring-forest-green dark:focus:ring-accent-herb outline-none resize-none"
                                            rows={3}
                                            placeholder="Add a note about this step..."
                                            value={noteDraft}
                                            onChange={(e) => setNoteDraft(e.target.value)}
                                            autoFocus
                                        />
                                        <button onClick={() => saveNote(currentStepData!.id)} aria-label="Save note" className="p-2 bg-forest-green dark:bg-accent-herb text-white dark:text-black rounded-lg hover:scale-105 transition-transform">
                                            <Save size={20} />
                                        </button>
                                    </div>
                                ) : (
                                    <button 
                                        onClick={() => startEditingNote(currentStepData!.id)}
                                        className={`flex items-center gap-2 text-sm font-medium transition-colors ${userNotes[currentStepData!.id] ? 'text-text-main dark:text-white bg-white dark:bg-white/5 p-3 rounded-lg border border-border-thin dark:border-gray-700 w-full text-left' : 'text-text-secondary hover:text-forest-green dark:hover:text-accent-herb'}`}
                                    >
                                        <Edit size={16} />
                                        {userNotes[currentStepData!.id] || "Add a private note to this step..."}
                                    </button>
                                )}
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* Timers from other steps */}
            <TimerBar
                hiddenTimerId={timerSpec?.id}
                onOpen={t => {
                    const step = allSteps.findIndex(s => `${recipe.id}:${s.id}` === t.id);
                    if (step >= 0) setCurrentStep(step);
                }}
            />

            {/* Footer Navigation */}
            <footer className="flex-none p-4 md:p-6 border-t border-border-thin dark:border-border-dark bg-white dark:bg-card-dark flex justify-between items-center z-20">
                <button 
                    onClick={() => setCurrentStep(Math.max(0, currentStep - 1))}
                    disabled={currentStep === 0}
                    aria-label="Previous step"
                    className="px-6 py-3 rounded-xl font-bold text-text-secondary disabled:opacity-30 hover:bg-gray-100 dark:hover:bg-white/5 transition-colors flex items-center gap-2"
                    data-tooltip="Previous Step"
                >
                    <ArrowLeft size={24} />
                    <span className="hidden md:inline">Previous</span>
                </button>
                
                <div className="flex flex-col items-center">
                    <div className="w-32 md:w-64 h-1.5 bg-bg-subtle dark:bg-white/10 rounded-full overflow-hidden">
                        <div className="h-full bg-forest-green dark:bg-accent-herb transition-all duration-300" style={{ width: `${progress}%` }}></div>
                    </div>
                </div>

                <button 
                    onClick={() => isFinished ? onClose() : setCurrentStep(Math.min(allSteps.length, currentStep + 1))}
                    aria-label={isFinished ? 'Finish' : 'Next step'} data-tooltip={isFinished ? "Complete and Exit" : "Next Step"}
                    className={`px-6 py-3 rounded-xl font-bold text-white dark:text-black transition-all shadow-lg flex items-center gap-2 ${isFinished ? 'bg-green-700 hover:bg-green-800 dark:bg-green-500 dark:hover:bg-green-400' : 'bg-forest-green dark:bg-accent-herb hover:scale-105'}`}
                >
                    <span className="hidden md:inline">{isFinished ? 'Finish' : 'Next Step'}</span>
                    {isFinished ? <Check size={24} /> : <ArrowRight size={24} />}
                </button>
            </footer>
        </main>
      </div>
    </Dialog>
  );
};

export default CookMode;
