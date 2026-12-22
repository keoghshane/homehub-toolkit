import { useEffect, useState } from 'react';
import { fetchMealieStarterPack } from '../api/client';
import type { MealieStarterPack } from '../api/types';
import { StatusPill } from './StatusPill';

export function MealieStarterPanel() {
  const [pack, setPack] = useState<MealieStarterPack | null>(null);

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

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <section className="card" aria-label="Mealie Starter Pack Export">
        <div className="card-header">
          <div className="card-title-row">
            <h2 className="card-title">Mealie 7-day starter pack</h2>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <StatusPill status="pass" label="Read-only preview" icon="none" />
              {pack ? (
                <button type="button" className="btn btn-secondary btn-sm" onClick={handleDownloadPack}>
                  Download Pack JSON
                </button>
              ) : null}
            </div>
          </div>
          <div className="card-subtitle">
            Sample 7-day household dinner pack with an aisle-grouped shopping list. Token-bearing API preloads are disabled in the web console so client credentials never enter the browser.
          </div>
        </div>

        <div className="banner banner-warn">
          <div className="banner-title">Client self-service / CLI export</div>
          <div className="banner-body">
            Download the pack JSON above or export it via CLI:
            <div className="mono" style={{ marginTop: '6px', fontSize: '12px' }}>
              node packages/core/dist/cli.js mealie-pack &gt; mealie-starter-pack.json
            </div>
            To preload via API, clients should import directly in their own Mealie instance (or an operator must explicitly opt in server-side with{' '}
            <code>TOOLKIT_ENABLE_OPERATOR_API_CALLS=1</code> and <code>TOOLKIT_ALLOW_OPERATOR_MUTATIONS=1</code>).
          </div>
        </div>
      </section>

      {pack ? (
        <>
          <section className="card" aria-label="Weekly Dinner Plan">
            <div className="card-header">
              <div className="card-title-row">
                <h3 className="card-title">7-day dinner plan ({pack.recipeCount} sample recipes)</h3>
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
