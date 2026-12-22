import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildMealieStarterPack, preloadRecipesToMealie } from '../src/mealie-starter.js';

describe('mealie-starter.ts', () => {
  it('builds a complete 7-day dinner starter pack with aisle-grouped shopping list', () => {
    const pack = buildMealieStarterPack();
    assert.equal(pack.recipeCount, 7);
    assert.equal(pack.recipes.length, 7);
    const days = new Set(pack.recipes.map((r) => r.day));
    assert.equal(days.size, 7);
    for (const r of pack.recipes) {
      assert.ok(r.name.length > 0);
      assert.ok(r.ingredients.length >= 4);
      assert.ok(r.instructions.length >= 3);
    }
    assert.ok(Object.keys(pack.shoppingListByAisle).includes('Produce'));
    assert.ok(Object.keys(pack.shoppingListByAisle).includes('Pantry'));
  });

  it('rejects invalid URL or missing API token cleanly', async () => {
    const badUrl = await preloadRecipesToMealie({ baseUrl: 'ftp://bad', apiKey: 'tok' });
    assert.equal(badUrl.errorCode, 'INVALID_URL');
    const missingTok = await preloadRecipesToMealie({ baseUrl: 'http://127.0.0.1:9000', apiKey: '  ' });
    assert.equal(missingTok.errorCode, 'MISSING_API_KEY');
  });
});
