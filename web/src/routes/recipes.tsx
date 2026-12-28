import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState, type SyntheticEvent } from 'react';
import { BookOpen } from 'lucide-react';

import { Button, ButtonPrimary, EmptyState, Input, List, ListRow, Notice, PageHeader, Section, Textarea, ListDetail, Sheet } from '@app/design';

import { $api, errorMessage, idempotencyKey, type Recipe } from '../api/client';
import { EditSheet } from '../edits';
import { RECIPE_TITLE_MAX } from './meals';

const INGREDIENT_MAX = 200;
const STEP_MAX = 2000;
const ITEMS_MAX = 40;

// Manage: the household's recipes, by title. The list stays the same one while recipes are opened beside it.
export function RecipesPage({ selected }: { selected?: string | undefined }) {
  const navigate = useNavigate();
  const [archived, setArchived] = useState(false);
  const recipes = $api.useQuery('get', '/recipes', { params: { query: archived ? { archived: true } : {} } });
  const list = recipes.data?.recipes ?? [];
  return (
    <ListDetail prompt="Choose a recipe to see how to make it">
      <PageHeader
        title="Recipes"
        description="What the family cooks."
        actions={
          <>
            <ButtonPrimary onClick={() => { void navigate({ to: '/recipes/$recipeId', params: { recipeId: 'new' } }); }}>Add recipe</ButtonPrimary>
            <Button variant="quiet" onClick={() => { setArchived(!archived); }}>
              {archived ? 'Hide archived' : 'Show archived'}
            </Button>
          </>
        }
      />
      {recipes.error && <Notice tone="error">{errorMessage(recipes.error)}</Notice>}
      {list.length ? (
        <Section title="All recipes" count={list.length}>
          <List>
            {list.map((r) => (
              <ListRow
                key={r.id}
                muted={r.archived}
                title={r.title}
                meta={[`Serves ${String(r.servings)}`, r.archived && 'Archived'].filter(Boolean).join(' · ')}
                action={{
                  label: `Open ${r.title}`,
                  current: r.id === selected,
                  onClick: () => { void navigate({ to: '/recipes/$recipeId', params: { recipeId: r.id } }); },
                }}
              />
            ))}
          </List>
        </Section>
      ) : (
        recipes.isSuccess && <EmptyState variant="surface" icon={BookOpen} title="No recipes yet" description="Add the family’s favorites to plan meals with them." />
      )}
      {selected && <RecipeDetail key={selected} recipeId={selected} onClose={() => { void navigate({ to: '/recipes', ignoreBlocker: true }); }} />}
    </ListDetail>
  );
}

function RecipeDetail({ recipeId, onClose }: { recipeId: string; onClose: () => void }) {
  const isNew = recipeId === 'new';
  const recipe = $api.useQuery('get', '/recipes/{recipeId}', { params: { path: { recipeId } } }, { enabled: !isNew });
  const [editing, setEditing] = useState(false);

  if (isNew) return <RecipeForm onDone={onClose} />;
  if (recipe.error) return <Sheet open placement="detail" title="Recipe" onClose={onClose}><Notice tone="error">{errorMessage(recipe.error)}</Notice></Sheet>;
  if (!recipe.data) return null;
  const r = recipe.data;
  if (editing) return <RecipeForm recipe={r} onDone={() => { setEditing(false); }} />;
  return (
    <Sheet
      open
      placement="detail"
      title={r.title}
      onClose={onClose}
      description={[`Serves ${String(r.servings)}`, r.archived && 'Archived'].filter(Boolean).join(' · ')}
      footer={<Button onClick={() => { setEditing(true); }}>Edit</Button>}
    >
      <Section title="Ingredients" count={r.ingredients.length}>
        <ul className="grid gap-2">
          {r.ingredients.map((x, i) => (
            <li key={i}>{x}</li>
          ))}
        </ul>
      </Section>
      <Section title="Steps" count={r.steps.length}>
        <ol className="grid list-decimal gap-4 ps-6">
          {r.steps.map((x, i) => (
            <li key={i} className="whitespace-pre-line">{x}</li>
          ))}
        </ol>
      </Section>
    </Sheet>
  );
}

function RecipeForm({ recipe, onDone }: { recipe?: Recipe; onDone: () => void }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [title, setTitle] = useState(recipe?.title ?? '');
  const [servings, setServings] = useState(String(recipe?.servings ?? 4));
  const [ingredients, setIngredients] = useState((recipe?.ingredients ?? []).join('\n'));
  const [steps, setSteps] = useState<string[]>(recipe?.steps.length ? recipe.steps : ['']);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['get', '/recipes'] });
  const create = $api.useMutation('post', '/recipes', { onSuccess: refresh });
  const update = $api.useMutation('put', '/recipes/{recipeId}', {
    onSuccess: (r) => {
      queryClient.setQueryData(['get', '/recipes/{recipeId}', { params: { path: { recipeId: r.id } } }], r);
      void refresh();
      void queryClient.invalidateQueries({ queryKey: ['get', '/meals'] });
    },
  });

  // Ingredients are one per line; blank lines and blank steps are dropped.
  const body = () => ({
    title: title.trim(),
    servings: Number(servings),
    ingredients: ingredients.split('\n').map((x) => x.trim()).filter(Boolean),
    steps: steps.map((x) => x.trim()).filter(Boolean),
  });
  const save = (archived: boolean) => (e?: SyntheticEvent) => {
    e?.preventDefault();
    if (recipe) {
      update.mutate({ params: { ...idempotencyKey(), path: { recipeId: recipe.id } }, body: { ...body(), archived, expectedVersion: recipe.version } }, { onSuccess: onDone });
    } else {
      create.mutate({ params: idempotencyKey(), body: body() }, {
        // Only while this form is still the open one.
        onSuccess: (r) => { void navigate({ to: '/recipes/$recipeId', params: { recipeId: r.id }, ignoreBlocker: true }); },
      });
    }
  };
  const lines = ingredients.split('\n').filter((x) => x.trim()).length;
  const error = create.error ?? update.error;
  const pending = create.isPending || update.isPending;

  return (
    <EditSheet
      open
      onClose={onDone}
      draft={{ title, servings, ingredients, steps }}
      title={recipe ? 'Edit recipe' : 'Add recipe'}
      footer={<ButtonPrimary form="recipe" type="submit" disabled={pending || title.trim() === '' || lines > ITEMS_MAX}>Save recipe</ButtonPrimary>}
      destructive={recipe && (
        <Button variant={recipe.archived ? 'secondary' : 'danger'} onClick={save(!recipe.archived)} disabled={pending}>
          {recipe.archived ? 'Restore' : 'Archive'}
        </Button>
      )}
    >
      <form id="recipe" onSubmit={save(recipe?.archived ?? false)} className="grid gap-6" aria-label={recipe ? 'Edit recipe' : 'Add recipe'}>
        <Input label="Name" value={title} onChange={(e) => { setTitle(e.target.value); }} maxLength={RECIPE_TITLE_MAX} required />
        <Input label="Serves" type="number" inputMode="numeric" min={1} max={100} value={servings} onChange={(e) => { setServings(e.target.value); }} required />
        <Textarea
          label="Ingredients"
          hint={`One per line, up to ${String(ITEMS_MAX)}, each up to ${String(INGREDIENT_MAX)} characters.`}
          rows={8}
          value={ingredients}
          onChange={(e) => { setIngredients(e.target.value); }}
        />
        {lines > ITEMS_MAX && <Notice tone="error">{`That's ${String(lines)} ingredients; the most is ${String(ITEMS_MAX)}.`}</Notice>}
        <Section title="Steps" description={`Up to ${String(ITEMS_MAX)}. Each step can have several lines.`}>
          <ol className="grid gap-4">
            {steps.map((step, i) => (
              // Steps have no ids: key by position, as the API returns them.
              <li key={i} className="grid gap-2">
                <Textarea
                  label={`Step ${String(i + 1)}`}
                  maxLength={STEP_MAX}
                  rows={3}
                  value={step}
                  onChange={(e) => { setSteps(steps.map((s, j) => (j === i ? e.target.value : s))); }}
                />
                <div>
                  <Button variant="quiet" aria-label={`Remove step ${String(i + 1)}`} onClick={() => { setSteps(steps.filter((_, j) => j !== i)); }}>
                    Remove
                  </Button>
                </div>
              </li>
            ))}
          </ol>
        </Section>
        <div className="flex flex-wrap gap-3">
          <Button onClick={() => { setSteps([...steps, '']); }} disabled={steps.length >= ITEMS_MAX}>Add a step</Button>
        </div>
        {error && <Notice tone="error">{errorMessage(error)}</Notice>}
      </form>
    </EditSheet>
  );
}
