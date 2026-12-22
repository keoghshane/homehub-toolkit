export interface StarterRecipe {
  day: string;
  slug: string;
  name: string;
  description: string;
  prepTime: string;
  cookTime: string;
  servings: number;
  tags: string[];
  ingredients: Array<{ text: string; aisle: string }>;
  instructions: string[];
}

export interface MealieStarterPack {
  packVersion: string;
  recipeCount: number;
  recipes: StarterRecipe[];
  shoppingListByAisle: Record<string, string[]>;
}

export const MEALIE_STARTER_RECIPES: StarterRecipe[] = [
  {
    day: 'Monday',
    slug: 'sheet-pan-lemon-herb-chicken-vegetables',
    name: 'Sheet-Pan Lemon Herb Chicken & Vegetables',
    description: 'Easy weeknight roast chicken with baby potatoes, carrots, and zucchini.',
    prepTime: 'PT15M',
    cookTime: 'PT35M',
    servings: 4,
    tags: ['weeknight', 'one-pan', 'chicken', 'gluten-free'],
    ingredients: [
      { text: '1.5 lb boneless skinless chicken thighs', aisle: 'Meat & Seafood' },
      { text: '1 lb baby Yukon gold potatoes, halved', aisle: 'Produce' },
      { text: '3 carrots, sliced', aisle: 'Produce' },
      { text: '2 zucchini, chopped', aisle: 'Produce' },
      { text: '1 lemon, zested and juiced', aisle: 'Produce' },
      { text: '3 tbsp olive oil', aisle: 'Pantry' },
      { text: '2 tsp dried Italian herbs', aisle: 'Spices' },
      { text: '1 tsp garlic powder', aisle: 'Spices' },
      { text: 'Salt and black pepper to taste', aisle: 'Spices' },
    ],
    instructions: [
      'Preheat oven to 425°F (220°C) and line a large baking sheet with parchment.',
      'Toss potatoes and carrots with half the olive oil, herbs, salt, and pepper; roast 15 minutes.',
      'Add chicken thighs and zucchini tossed with remaining oil, lemon juice, zest, and garlic powder.',
      'Roast 20 more minutes until chicken reaches 165°F internal temperature and vegetables are tender.',
    ],
  },
  {
    day: 'Tuesday',
    slug: 'beef-black-bean-taco-bowls',
    name: 'Beef & Black Bean Taco Bowls',
    description: 'Hearty seasoned beef, black beans, rice, and fresh toppings.',
    prepTime: 'PT10M',
    cookTime: 'PT20M',
    servings: 4,
    tags: ['weeknight', 'family', 'taco-night'],
    ingredients: [
      { text: '1 lb lean ground beef', aisle: 'Meat & Seafood' },
      { text: '1 can (15 oz) black beans, drained and rinsed', aisle: 'Pantry' },
      { text: '1 cup long-grain white rice', aisle: 'Pantry' },
      { text: '1 packet taco seasoning (or 2 tbsp homemade)', aisle: 'Spices' },
      { text: '1 cup shredded cheddar cheese', aisle: 'Dairy' },
      { text: '1 cup salsa', aisle: 'Pantry' },
      { text: '2 avocados, sliced', aisle: 'Produce' },
      { text: '1 lime, cut into wedges', aisle: 'Produce' },
    ],
    instructions: [
      'Cook rice according to package directions.',
      'Brown ground beef in a skillet over medium-high heat; drain excess fat.',
      'Stir in taco seasoning, 1/4 cup water, and black beans; simmer 5 minutes.',
      'Assemble bowls with rice, beef mixture, cheese, salsa, avocado, and lime.',
    ],
  },
  {
    day: 'Wednesday',
    slug: 'one-pot-creamy-tomato-basil-pasta',
    name: 'One-Pot Creamy Tomato Basil Pasta',
    description: 'Fast 25-minute comforting pasta cooked right in the sauce.',
    prepTime: 'PT5M',
    cookTime: 'PT20M',
    servings: 4,
    tags: ['weeknight', 'one-pot', 'vegetarian', 'pasta'],
    ingredients: [
      { text: '12 oz penne pasta', aisle: 'Pantry' },
      { text: '1 can (28 oz) crushed tomatoes', aisle: 'Pantry' },
      { text: '3 cups vegetable broth', aisle: 'Pantry' },
      { text: '3 cloves garlic, minced', aisle: 'Produce' },
      { text: '1/2 cup heavy cream', aisle: 'Dairy' },
      { text: '1/2 cup grated Parmesan cheese', aisle: 'Dairy' },
      { text: '1 bunch fresh basil, torn', aisle: 'Produce' },
      { text: '2 tbsp olive oil', aisle: 'Pantry' },
    ],
    instructions: [
      'Warm olive oil in a large pot; sauté garlic 1 minute until fragrant.',
      'Add crushed tomatoes, broth, and uncooked pasta. Bring to a boil, then simmer uncovered 12–14 minutes, stirring often.',
      'Remove from heat; stir in heavy cream, Parmesan, and fresh basil.',
      'Season with salt and pepper and serve warm.',
    ],
  },
  {
    day: 'Thursday',
    slug: 'honey-garlic-salmon-rice-broccoli',
    name: 'Honey Garlic Salmon with Jasmine Rice & Broccoli',
    description: 'Quick glazed salmon fillets with steamed broccoli and fluffy rice.',
    prepTime: 'PT10M',
    cookTime: 'PT18M',
    servings: 4,
    tags: ['weeknight', 'seafood', 'high-protein'],
    ingredients: [
      { text: '4 salmon fillets (about 6 oz each)', aisle: 'Meat & Seafood' },
      { text: '1 lb broccoli florets', aisle: 'Produce' },
      { text: '1 cup jasmine rice', aisle: 'Pantry' },
      { text: '3 tbsp honey', aisle: 'Pantry' },
      { text: '3 tbsp low-sodium soy sauce', aisle: 'Pantry' },
      { text: '2 cloves garlic, minced', aisle: 'Produce' },
      { text: '1 tbsp sesame oil', aisle: 'Pantry' },
    ],
    instructions: [
      'Cook jasmine rice according to package directions.',
      'Whisk honey, soy sauce, garlic, and sesame oil in a small bowl.',
      'Bake salmon and broccoli at 400°F (205°C) for 12–15 minutes, brushing half the glaze over salmon before baking.',
      'Drizzle remaining glaze over warm salmon and serve with rice and broccoli.',
    ],
  },
  {
    day: 'Friday',
    slug: 'skillet-margherita-pizza',
    name: 'Homemade Skillet Margherita Pizza',
    description: 'Crispy cast-iron Friday night pizza with fresh mozzarella and basil.',
    prepTime: 'PT15M',
    cookTime: 'PT15M',
    servings: 4,
    tags: ['friday', 'family', 'vegetarian', 'pizza'],
    ingredients: [
      { text: '1 lb store-bought fresh pizza dough', aisle: 'Bakery' },
      { text: '1/2 cup pizza sauce', aisle: 'Pantry' },
      { text: '8 oz fresh mozzarella, sliced', aisle: 'Dairy' },
      { text: 'Fresh basil leaves', aisle: 'Produce' },
      { text: '1 tbsp olive oil', aisle: 'Pantry' },
    ],
    instructions: [
      'Preheat oven to 475°F (245°C). Coat a 12-inch cast-iron skillet with olive oil.',
      'Press dough evenly into the skillet. Spread pizza sauce and top with mozzarella.',
      'Cook on the stovetop over medium heat 3 minutes to crisp the bottom, then transfer to oven for 10–12 minutes.',
      'Top with fresh basil before slicing.',
    ],
  },
  {
    day: 'Saturday',
    slug: 'slow-simmered-turkey-chili',
    name: 'Slow-Simmered Turkey Chili',
    description: 'Make-ahead batch chili perfect for weekend dinner and easy lunches.',
    prepTime: 'PT15M',
    cookTime: 'PT45M',
    servings: 6,
    tags: ['batch-cook', 'freezer-friendly', 'high-protein'],
    ingredients: [
      { text: '1.5 lb ground turkey', aisle: 'Meat & Seafood' },
      { text: '1 yellow onion, diced', aisle: 'Produce' },
      { text: '2 bell peppers, diced', aisle: 'Produce' },
      { text: '1 can (15 oz) kidney beans, drained', aisle: 'Pantry' },
      { text: '1 can (28 oz) diced tomatoes', aisle: 'Pantry' },
      { text: '2 tbsp chili powder', aisle: 'Spices' },
      { text: '1 tbsp ground cumin', aisle: 'Spices' },
      { text: '1 cup chicken broth', aisle: 'Pantry' },
    ],
    instructions: [
      'Cook ground turkey with onion and bell peppers in a Dutch oven until browned.',
      'Add chili powder and cumin; stir 1 minute.',
      'Pour in diced tomatoes, kidney beans, and broth. Bring to a boil, then simmer gently 35–40 minutes.',
      'Adjust salt to taste and serve with optional sour cream or shredded cheese.',
    ],
  },
  {
    day: 'Sunday',
    slug: 'herb-roasted-pork-tenderloin-potatoes',
    name: 'Herb-Roasted Pork Tenderloin with Mashed Potatoes & Green Beans',
    description: 'Simple Sunday family dinner with minimal cleanup.',
    prepTime: 'PT15M',
    cookTime: 'PT30M',
    servings: 4,
    tags: ['sunday-dinner', 'family', 'gluten-free'],
    ingredients: [
      { text: '1.5 lb pork tenderloin', aisle: 'Meat & Seafood' },
      { text: '2 lb russet or Yukon gold potatoes, peeled and cubed', aisle: 'Produce' },
      { text: '1 lb fresh green beans, trimmed', aisle: 'Produce' },
      { text: '4 tbsp unsalted butter', aisle: 'Dairy' },
      { text: '1/2 cup milk', aisle: 'Dairy' },
      { text: '2 tsp Dijon mustard', aisle: 'Pantry' },
      { text: '1 tsp dried rosemary', aisle: 'Spices' },
      { text: '2 tbsp olive oil', aisle: 'Pantry' },
    ],
    instructions: [
      'Preheat oven to 400°F (205°C). Rub pork with olive oil, Dijon mustard, rosemary, salt, and pepper.',
      'Roast pork 22–25 minutes until internal temperature reaches 145°F; rest 5 minutes before slicing.',
      'Boil potatoes 15 minutes until fork-tender; drain and mash with butter, warm milk, and salt.',
      'Steam or roast green beans 10 minutes and serve alongside sliced pork and potatoes.',
    ],
  },
];

export function buildMealieStarterPack(): MealieStarterPack {
  const byAisle = new Map<string, string[]>();
  for (const recipe of MEALIE_STARTER_RECIPES) {
    for (const ing of recipe.ingredients) {
      const list = byAisle.get(ing.aisle) ?? [];
      list.push(`${ing.text} (${recipe.day})`);
      byAisle.set(ing.aisle, list);
    }
  }
  const shoppingListByAisle: Record<string, string[]> = {};
  for (const aisle of [...byAisle.keys()].sort((a, b) => a.localeCompare(b))) {
    shoppingListByAisle[aisle] = byAisle.get(aisle) ?? [];
  }
  return {
    packVersion: '1.0.0',
    recipeCount: MEALIE_STARTER_RECIPES.length,
    recipes: MEALIE_STARTER_RECIPES,
    shoppingListByAisle,
  };
}

export interface MealiePreloadResult {
  createdCount: number;
  skippedExistingCount: number;
  failedCount: number;
  errorCode: string | null;
}

/**
 * Optionally preloads the 7-day starter pack into a live Mealie instance using its REST API.
 * Uses the provided API token strictly in memory; never logs or persists credentials.
 */
export async function preloadRecipesToMealie(options: {
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
}): Promise<MealiePreloadResult> {
  let cleanUrl: string;
  try {
    const u = new URL(options.baseUrl.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return { createdCount: 0, skippedExistingCount: 0, failedCount: 0, errorCode: 'INVALID_URL' };
    }
    u.username = '';
    u.password = '';
    u.search = '';
    u.hash = '';
    cleanUrl = u.toString().replace(/\/+$/, '');
  } catch {
    return { createdCount: 0, skippedExistingCount: 0, failedCount: 0, errorCode: 'INVALID_URL' };
  }

  const token = options.apiKey.trim();
  if (!token) {
    return { createdCount: 0, skippedExistingCount: 0, failedCount: 0, errorCode: 'MISSING_API_KEY' };
  }

  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.min(30_000, Math.round(options.timeoutMs))
      : 10_000;

  let createdCount = 0;
  let skippedExistingCount = 0;
  let failedCount = 0;

  for (const recipe of MEALIE_STARTER_RECIPES) {
    try {
      const checkRes = await fetch(`${cleanUrl}/api/recipes/${encodeURIComponent(recipe.slug)}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (checkRes.ok) {
        skippedExistingCount += 1;
        continue;
      }

      const createRes = await fetch(`${cleanUrl}/api/recipes`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ name: recipe.name }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!createRes.ok) {
        failedCount += 1;
        continue;
      }
      const slug = String(await createRes.json()).replace(/^"|"$/g, '').trim() || recipe.slug;

      const patchRes = await fetch(`${cleanUrl}/api/recipes/${encodeURIComponent(slug)}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          description: recipe.description,
          prepTime: recipe.prepTime,
          performTime: recipe.cookTime,
          recipeYield: `${recipe.servings} servings`,
          recipeIngredient: recipe.ingredients.map((i) => ({ note: i.text })),
          recipeInstructions: recipe.instructions.map((text) => ({ text })),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (patchRes.ok) {
        createdCount += 1;
      } else {
        failedCount += 1;
      }
    } catch {
      failedCount += 1;
    }
  }

  return {
    createdCount,
    skippedExistingCount,
    failedCount,
    errorCode: failedCount > 0 ? 'MEALIE_PRELOAD_PARTIAL_OR_FAILED' : null,
  };
}
