import type { Migration } from '../migrations/migrator';

export const obligations = '_calendar_series_obligations';
export const sparseTables = Object.freeze({ [obligations]: Object.freeze({
  id: 'TEXT PRIMARY KEY NOT NULL', scope_id: 'TEXT NOT NULL', resource_id: 'TEXT NOT NULL',
  series_id: 'TEXT NOT NULL REFERENCES calendar_series(id)', generation_id: 'TEXT NOT NULL REFERENCES _calendar_series_generations(id)',
}) });

/** A resource directory follows the published pointer, not the pending grant.
 * Maintain the index in the publication transaction, even for an empty window. */
export function installSparseDirectory(database: Parameters<Migration['up']>[0]) {
  database.run('CREATE TABLE ' + obligations + ' (' + Object.entries(sparseTables[obligations]).map(([name, type]) => name + ' ' + type).join(',') + ')');
  database.run('CREATE UNIQUE INDEX calendar_obligations_by_resource ON ' + obligations + '(scope_id,resource_id,series_id)');
  database.run('CREATE INDEX calendar_obligations_by_series ON ' + obligations + '(series_id)');
  const populate = `INSERT INTO ${obligations}(id,scope_id,resource_id,series_id,generation_id)
    SELECT g.id || '/' || j.key,g.scope_id,j.value,g.series_id,g.id
    FROM calendar_series s JOIN _calendar_series_generations g ON g.id=s.published_generation_id AND g.scope_id=s.scope_id AND g.series_id=s.id
    JOIN json_each(g.authoring_json,'$.template.resourceIds') j WHERE s.lifecycle='active'`;
  database.run(populate);
  database.run(`CREATE TRIGGER calendar_obligations_switch AFTER UPDATE OF published_generation_id,lifecycle ON calendar_series
    WHEN OLD.published_generation_id IS NOT NEW.published_generation_id OR OLD.lifecycle IS NOT NEW.lifecycle BEGIN
      DELETE FROM ${obligations} WHERE series_id=NEW.id;
      ${populate} AND s.id=NEW.id;
      SELECT CASE WHEN NEW.lifecycle='active' AND NEW.published_generation_id IS NOT NULL AND
        NOT EXISTS(SELECT 1 FROM ${obligations} WHERE series_id=NEW.id) THEN RAISE(ABORT,'Missing published resource obligations') END;
    END`);
}
