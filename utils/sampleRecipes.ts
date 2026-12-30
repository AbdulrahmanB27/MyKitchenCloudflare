import { v4 as uuidv4 } from 'uuid';
import type { Ingredient, Instruction, Recipe } from '../types';

type SampleIngredient = [amount: number, unit: string, item: string, notes?: string];
type SampleStep = Omit<Instruction, 'id'>;
type Sample = Pick<Recipe, 'name' | 'description' | 'tags' | 'image' | 'prepTime' | 'cookTime' | 'servings' | 'storageNotes' | 'nutrition' | 'cookware'>
    & { category?: Recipe['category'], ingredients: SampleIngredient[], steps: SampleStep[] };

const SAMPLES: Sample[] = [
    {
        name: 'Blueberry Pancakes',
        description: 'Thick, fluffy pancakes with warm maple syrup and plenty of berries.',
        tags: ['Breakfast', 'Vegetarian', 'Quick'], cookware: ['Frying pan', 'Mixing bowl'],
        image: '/samples/blueberry-pancakes.webp', prepTime: 10, cookTime: 15, servings: 4,
        nutrition: { calories: 390, protein: 10, carbs: 62, fat: 11 },
        ingredients: [
            [2, 'cups', 'All-purpose flour'], [1, 'tbsp', 'Baking powder'], [2, 'tbsp', 'Sugar'], [0.5, 'tsp', 'Salt'],
            [1.5, 'cups', 'Milk'], [2, '', 'Eggs'], [3, 'tbsp', 'Butter', 'melted, plus more for the pan'],
            [1.5, 'cups', 'Blueberries'], [0.25, 'cup', 'Maple syrup', 'to serve']
        ],
        steps: [
            { title: 'Mix the dry ingredients', text: 'Whisk the flour, baking powder, sugar and salt in a large bowl.' },
            { title: 'Make the batter', text: 'Whisk the milk, eggs and melted butter, pour into the bowl and stir until just combined.', tip: 'A few lumps are fine. Too much stirring makes flat, tough pancakes.' },
            { title: 'Rest', text: 'Let the batter rest while the pan heats up over medium heat.', timer: 5 },
            { title: 'Cook', text: 'Butter the pan and pour in 1/4 cup of batter per pancake. Scatter over a few blueberries. Cook until bubbles form on top.', timer: 3 },
            { title: 'Flip', text: 'Flip and cook until golden underneath. Repeat with the rest of the batter.', timer: 2 },
            { title: 'Serve', text: 'Stack them up with the remaining blueberries and warm maple syrup.' }
        ],
        storageNotes: 'Keeps 2 days in the fridge or 2 months in the freezer. Reheat in a toaster.'
    },
    {
        name: 'Red Lentil Soup',
        description: 'A silky one-pot soup with cumin, lemon and a swirl of yogurt.',
        tags: ['Dinner', 'Healthy', 'Vegetarian', 'Meal Prep'], cookware: ['Large pot', 'Blender'],
        image: '/samples/lentil-soup.webp', prepTime: 10, cookTime: 30, servings: 4,
        nutrition: { calories: 280, protein: 15, carbs: 42, fat: 6 },
        ingredients: [
            [1, 'tbsp', 'Olive oil'], [1, '', 'Onion', 'chopped'], [2, '', 'Carrots', 'diced'], [3, 'cloves', 'Garlic', 'minced'],
            [2, 'tsp', 'Ground cumin'], [0.5, 'tsp', 'Red pepper flakes'], [1.5, 'cups', 'Red lentils', 'rinsed'],
            [5, 'cups', 'Vegetable broth'], [1, '', 'Lemon'], [0.25, 'cup', 'Plain yogurt'], [2, 'tbsp', 'Parsley', 'chopped']
        ],
        steps: [
            { title: 'Soften the vegetables', text: 'Heat the oil in a large pot over medium heat. Cook the onion and carrots until soft.', timer: 8 },
            { title: 'Add the spices', text: 'Stir in the garlic, cumin and pepper flakes and cook until fragrant.', timer: 1 },
            { title: 'Simmer', text: 'Add the lentils and broth. Bring to a boil, then lower the heat and simmer until the lentils fall apart.', timer: 20 },
            { title: 'Blend', text: 'Blend half of the soup and stir it back in.', tip: 'Let it cool a little first, and leave the lid slightly open so steam can escape.' },
            { title: 'Finish', text: 'Squeeze in the juice of half the lemon and season with salt. Top with yogurt and parsley, and serve with lemon wedges.' }
        ],
        storageNotes: 'Keeps 4 days in the fridge and freezes well for 3 months. Add the yogurt when you serve it.'
    },
    {
        name: 'Chicken Burrito Bowls',
        description: 'Colorful lunch bowls that keep well, so one session covers the week.',
        tags: ['Lunch', 'Meal Prep', 'High Protein', 'Gluten Free'], cookware: ['Pot', 'Grill pan'],
        image: '/samples/burrito-bowl.webp', prepTime: 20, cookTime: 25, servings: 4,
        nutrition: { calories: 560, protein: 44, carbs: 68, fat: 13 },
        ingredients: [
            [1.5, 'lbs', 'Chicken breast'], [1, 'tbsp', 'Chili powder'], [1, 'tsp', 'Ground cumin'], [1, 'tbsp', 'Olive oil'],
            [1.5, 'cups', 'White rice', 'uncooked'], [1, 'can', 'Black beans', 'drained and rinsed'], [1, 'can', 'Corn', 'drained'],
            [2, '', 'Tomatoes', 'diced'], [1, 'head', 'Romaine lettuce', 'chopped'], [1, '', 'Avocado', 'sliced'], [1, '', 'Lime']
        ],
        steps: [
            { title: 'Cook the rice', text: 'Cook the rice as the package says. Fluff it with a fork and let it cool a little.', timer: 18 },
            { title: 'Season the chicken', text: 'Rub the chicken with the oil, chili powder, cumin and a good pinch of salt.' },
            { title: 'Grill the chicken', text: 'Cook over medium-high heat, turning once, until the thickest part reaches 165°F (74°C).', timer: 12 },
            { title: 'Rest and slice', text: 'Let the chicken rest, then slice it into strips.', timer: 5 },
            { title: 'Build the bowls', text: 'Divide the rice between the bowls. Add the chicken, beans, corn, tomatoes, lettuce and avocado, and squeeze over the lime.' }
        ],
        storageNotes: 'Keeps 4 days in the fridge. Pack the lettuce and avocado separately and add them on the day.'
    },
    {
        name: 'Shakshuka',
        description: 'Eggs poached in a spiced tomato and pepper sauce, straight from the pan.',
        tags: ['Breakfast', 'Dinner', 'Vegetarian', 'Quick'], cookware: ['Large skillet with lid'],
        image: '/samples/shakshuka.webp', prepTime: 10, cookTime: 25, servings: 3,
        nutrition: { calories: 310, protein: 17, carbs: 20, fat: 19 },
        ingredients: [
            [2, 'tbsp', 'Olive oil'], [1, '', 'Onion', 'thinly sliced'], [2, '', 'Red bell peppers', 'thinly sliced'], [4, 'cloves', 'Garlic', 'sliced'],
            [2, 'tsp', 'Paprika'], [1, 'tsp', 'Ground cumin'], [28, 'oz', 'Crushed tomatoes'], [5, '', 'Eggs'],
            [0.5, 'cup', 'Feta', 'crumbled'], [0.25, 'cup', 'Cilantro', 'chopped']
        ],
        steps: [
            { title: 'Cook the peppers', text: 'Heat the oil in a large skillet over medium heat. Cook the onion and peppers until very soft.', timer: 10 },
            { title: 'Add the spices', text: 'Stir in the garlic, paprika and cumin.', timer: 1 },
            { title: 'Simmer the sauce', text: 'Pour in the tomatoes, season with salt and simmer until thick.', timer: 10 },
            { title: 'Add the eggs', text: 'Make five wells in the sauce and crack an egg into each. Cover and cook until the whites are set.', timer: 6, tip: 'Look early. The yolks keep cooking after you take the pan off the heat.' },
            { title: 'Serve', text: 'Scatter over the feta and cilantro and bring the pan to the table with warm bread.' }
        ],
        storageNotes: 'The sauce keeps 4 days in the fridge. Add fresh eggs when you reheat it.'
    },
    {
        name: 'Spaghetti Carbonara',
        description: 'The Roman classic: eggs, hard cheese, crisp bacon and black pepper. No cream.',
        tags: ['Dinner', 'Italian', 'Pasta', 'Quick'], cookware: ['Large pot', 'Frying pan'],
        image: '/samples/carbonara.webp', prepTime: 10, cookTime: 15, servings: 4,
        nutrition: { calories: 650, protein: 28, carbs: 74, fat: 26 },
        ingredients: [
            [400, 'g', 'Spaghetti'], [150, 'g', 'Thick-cut bacon', 'beef, turkey or pancetta, cubed'], [4, '', 'Eggs'],
            [100, 'g', 'Pecorino Romano', 'finely grated'], [2, 'tsp', 'Black pepper', 'freshly cracked']
        ],
        steps: [
            { title: 'Boil the pasta', text: 'Cook the spaghetti in well-salted water until al dente. Save a cup of the pasta water before you drain it.', timer: 9 },
            { title: 'Crisp the bacon', text: 'Meanwhile, cook the bacon in a large pan over medium heat until crisp. Take the pan off the heat and keep the fat.', timer: 7 },
            { title: 'Mix the sauce', text: 'Whisk the eggs, cheese and pepper to a thick paste.' },
            { title: 'Bring it together', text: 'Toss the hot pasta in the bacon pan, off the heat. Pour in the egg mixture and keep tossing, adding pasta water until it turns creamy.', tip: 'Keep the pan off the heat, or the eggs will scramble.' },
            { title: 'Serve', text: 'Serve right away with more cheese and pepper.' }
        ],
        storageNotes: 'Best eaten fresh.'
    }
];

// A few recipes to try the app with. They belong to the person like any other recipe: they can edit or delete them.
export const createSampleRecipes = (): Recipe[] => SAMPLES.map(({ ingredients, steps, category = 'Entrees', ...recipe }, index) => {
    const now = Date.now() - index; // Keeps them in this order in "Recently Added"
    return {
        ...recipe, id: uuidv4(), category, components: [],
        ingredients: ingredients.map(([amount, unit, item, notes]): Ingredient => ({ id: uuidv4(), amount, unit, item, notes })),
        instructions: steps.map((step): Instruction => ({ id: uuidv4(), ...step })),
        favorite: false, archived: false, shareToFamily: false, createdAt: now, updatedAt: now
    };
});
