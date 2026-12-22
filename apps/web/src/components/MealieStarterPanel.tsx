import { useEffect, useState, type FormEvent } from 'react';
import { describeApiError, fetchMealieStarterPack, preloadMealieRecipes } from '../api/client';
import type { MealiePreloadResult, MealieStarterPack } from '../api/types';
import { StatusPill } from './StatusPill';

export function MealieStarterPanel() {
  const [pack, setPack] = useState<MealieStarterPack | null>(null);
  const [mealieUrl, setMealieUrl] = useState('');
  const [mealieToken, setMealieToken] = useState('');
  const [loading, setLoading] = useState(false);
  const [preloadResult, setPreloadResult] = useState<MealiePreloadResult | null>(null);
  const [errorInfo, setErrorInfo] = useState<ReturnType<typeof describeApiError> | null>(null);

  useEffect(() => {
    void fetchMealieStarterPack()
      .then((data) => setPack(data))
      .catch(() => {
        // Offline banner handles unreachable state
      });
  }, []);

  function handleDownloadPack() {
    if (!pack) {
      return;
    }
    const blob = new Blob([JSON.stringify(pack, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `mealie-7-day-starter-pack-v${pack.packVersion}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function handlePreload(e: FormEvent) {
    e.preventDefault();
    if (!mealieUrl.trim() || !mealieToken.trim() || loading) {
      return;
    }
    setLoading(true);
    setErrorInfo(null);
    setPreloadResult(null);
    try {
      const res = await preloadMealieRecipes({ baseUrl: mealieUrl, apiKey: mealieToken });
      setPreloadResult(res);
      setMealieToken('');
    } catch (err) {
      setErrorInfo(describeApiError(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <form className="card" onSubmit={handlePreload}>
        <div className="card-header">
          <div className="card-title-row">
            <h2 className="card-title">Mealie 7-day starter pack</h2>
            {pack ? (
              <button type="button" className="btn btn-secondary btn-sm" onClick={handleDownloadPack}>
                Download Pack JSON
              </button>
            ) : null}
          </div>
          <div className="card-subtitle">
            Preload a balanced week of 7 practical household dinners into a fresh Mealie instance. Duplicate slugs are skipped automatically; API tokens are used strictly in memory and cleared after submit.
          </div>
        </div>

        <div className="form-grid">
          <label className="field">
            <span className="field-label">Mealie base URL</span>
            <input
              type="text"
              className="input mono"
              placeholder="http://127.0.0.1:9925"
              value={mealieUrl}
              onChange={(e) => setMealieUrl(e.target.value)}
            />
          </label>

          <label className="field">
            <span className="field-label">Mealie API token (in-memory only, cleared on submit)</span>
            <input
              type="text"
              autoComplete="off"
              className="input mono"
              placeholder="Paste token when ready to preload"
              value={mealieToken}
              onChange={(e) => setMealieToken(e.target.value)}
            />
          </label>
        </div>

        <div className="form-actions">
          <span className="subtle" style={{ fontSize: '12.5px' }}>
            Tokens are never written to localStorage, SQLite, or logs.
          </span>
          <button
            className="btn"
            type="submit"
            disabled={!mealieUrl.trim() || !mealieToken.trim() || loading}
          >
            {loading ? 'Preloading Recipes...' : 'Preload 7 Recipes to Mealie'}
          </button>
        </div>
      </form>

      {errorInfo ? (
        <div className="banner banner-fail" role="alert">
          <div className="banner-header">
            <span className="banner-title">{errorInfo.title}</span>
            <StatusPill status="fail" label={errorInfo.errorCode} icon="none" />
          </div>
          <div className="banner-body">{errorInfo.detail}</div>
        </div>
      ) : null}

      {preloadResult ? (
        <div className={`banner ${preloadResult.failedCount > 0 ? 'banner-warn' : 'banner-pass'}`} role="status">
          <div className="banner-header">
            <span className="banner-title">Mealie preload finished</span>
            {preloadResult.errorCode ? (
              <StatusPill status="warn" label={preloadResult.errorCode} icon="none" />
            ) : (
              <StatusPill status="pass" label="Complete" />
            )}
          </div>
          <div className="banner-body">
            Created: <strong>{preloadResult.createdCount}</strong> • Skipped existing:{' '}
            <strong>{preloadResult.skippedExistingCount}</strong> • Failed:{' '}
            <strong>{preloadResult.failedCount}</strong>
          </div>
        </div>
      ) : null}

      {pack ? (
        <>
          <section className="card" aria-label="Weekly Dinner Plan">
            <div className="card-header">
              <div className="card-title-row">
                <h3 className="card-title">7-day dinner plan ({pack.recipeCount} recipes)</h3>
                <StatusPill status="neutral" label={`v${pack.packVersion}`} icon="none" />
              </div>
            </div>

            <div className="table-wrap">
              <table className="ops-table">
                <thead>
                  <tr>
                    <th>Day</th>
                    <th>Recipe</th>
                    <th>Servings</th>
                    <th>Ingredients</th>
                    <th>Tags</th>
                  </tr>
                </thead>
                <tbody>
                  {pack.recipes.map((recipe) => (
                    <tr key={recipe.slug}>
                      <td style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{recipe.day}</td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{recipe.name}</div>
                        <div className="muted" style={{ fontSize: '12px' }}>
                          {recipe.description}
                        </div>
                      </td>
                      <td className="mono tabular-nums">{recipe.servings}</td>
                      <td className="mono tabular-nums">{recipe.ingredients.length}</td>
                      <td className="muted" style={{ fontSize: '12px' }}>
                        {recipe.tags.join(', ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="card" aria-label="Merged Weekly Shopping List">
            <div className="card-header">
              <h3 className="card-title">Merged weekly shopping list by aisle</h3>
            </div>
            <div className="table-wrap">
              <table className="ops-table">
                <thead>
                  <tr>
                    <th>Aisle</th>
                    <th>Items</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(pack.shoppingListByAisle).map(([aisle, items]) => (
                    <tr key={aisle}>
                      <td style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{aisle}</td>
                      <td className="muted">{items.join(' • ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : null}
    </div>
  );
}
