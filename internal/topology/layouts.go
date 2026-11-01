package topology

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apierr"
	"github.com/jooservices/network-management/internal/platform/events"
)

// Layout stores map positions owned by one user.
type Layout struct {
	ID        string              `json:"id"`
	Name      string              `json:"name"`
	Positions map[string]Position `json:"positions"`
	CreatedBy string              `json:"created_by"`
	CreatedAt time.Time           `json:"created_at"`
}

func userID(p *identity.Principal) (uuid.UUID, error) {
	id, err := uuid.Parse(p.UserID)
	if err != nil {
		return uuid.Nil, apierr.Forbidden
	}
	return id, nil
}

func scanLayout(row pgx.Row) (Layout, error) {
	var out Layout
	var id, createdBy uuid.UUID
	var raw []byte
	if err := row.Scan(&id, &out.Name, &raw, &createdBy, &out.CreatedAt); err != nil {
		return Layout{}, err
	}
	if err := json.Unmarshal(raw, &out.Positions); err != nil {
		return Layout{}, err
	}
	if out.Positions == nil {
		out.Positions = map[string]Position{}
	}
	out.ID, out.CreatedBy = id.String(), createdBy.String()
	return out, nil
}

// Layouts lists the caller's saved layouts.
func (a *API) Layouts(ctx context.Context, p *identity.Principal) ([]Layout, error) {
	uid, err := userID(p)
	if err != nil {
		return nil, err
	}
	rows, err := a.pool.Query(ctx, `SELECT id, name, positions, created_by, created_at FROM topology_layouts WHERE created_by=$1 ORDER BY created_at DESC, id`, uid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Layout{}
	for rows.Next() {
		layout, err := scanLayout(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, layout)
	}
	return out, rows.Err()
}

func validateLayout(name string, positions map[string]Position) *apierr.Validation {
	v := &apierr.Validation{}
	name = strings.TrimSpace(name)
	if n := len([]rune(name)); n == 0 || n > 100 {
		v.Add("name", "field_invalid", "The name must be 1 to 100 characters.")
	}
	if positions == nil {
		v.Add("positions", "field_required", "Send a positions object, which may be empty.")
	}
	if len(positions) > 0 {
		for id, pos := range positions {
			field := "positions." + id
			if _, err := uuid.Parse(id); err != nil {
				v.Add(field, "node_id_invalid", "Each position key must be a node UUID.")
			}
			if math.IsNaN(pos.X) || math.IsInf(pos.X, 0) || math.IsNaN(pos.Y) || math.IsInf(pos.Y, 0) {
				v.Add(field, "position_invalid", "Coordinates must be finite numbers.")
			}
		}
	}
	return v
}

func uniqueName(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "topology_layouts_name_key"
}

func recordLayout(ctx context.Context, tx pgx.Tx, p *identity.Principal, action, id, name string, detail map[string]any) error {
	return (audit.Writer{}).Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: action, TargetType: "topology_layout", TargetID: id, TargetName: name, Detail: detail})
}

// CreateLayout saves a named layout and records its creation in the same transaction.
func (a *API) CreateLayout(ctx context.Context, p *identity.Principal, name string, positions map[string]Position) (*Layout, error) {
	name = strings.TrimSpace(name)
	if v := validateLayout(name, positions); !v.Empty() {
		return nil, v
	}
	uid, err := userID(p)
	if err != nil {
		return nil, err
	}
	if err := a.checkReadablePositions(ctx, p, positions); err != nil {
		return nil, err
	}
	positionJSON, err := json.Marshal(positions)
	if err != nil {
		return nil, err
	}
	id, err := uuid.NewV7()
	if err != nil {
		return nil, err
	}
	tx, err := a.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `INSERT INTO topology_layouts (id, name, positions, created_by) VALUES ($1,$2,$3,$4)`, id, name, positionJSON, uid); err != nil {
		if uniqueName(err) {
			return nil, apierr.Conflict("topology_layout_name_taken", "That layout name is already in use", "Choose another name.")
		}
		return nil, err
	}
	if err := recordLayout(ctx, tx, p, "topology.layout.created", id.String(), name, map[string]any{"positions": len(positions)}); err != nil {
		return nil, err
	}
	layout, err := scanLayout(tx.QueryRow(ctx, `SELECT id, name, positions, created_by, created_at FROM topology_layouts WHERE id=$1`, id))
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &layout, nil
}

func (a *API) checkReadablePositions(ctx context.Context, p *identity.Principal, positions map[string]Position) error {
	if len(positions) == 0 {
		return nil
	}
	ids := make([]uuid.UUID, 0, len(positions))
	for rawID := range positions {
		id, err := uuid.Parse(rawID)
		if err != nil {
			return apierr.NotFound
		}
		ids = append(ids, id)
	}
	rows, err := a.pool.Query(ctx, `SELECT n.id, z.name FROM nodes n JOIN zones z ON z.id=n.zone_id WHERE n.id=ANY($1::uuid[]) AND n.archived_at IS NULL`, ids)
	if err != nil {
		return err
	}
	seen := make(map[uuid.UUID]bool, len(ids))
	for rows.Next() {
		var id uuid.UUID
		var zone string
		if err := rows.Scan(&id, &zone); err != nil {
			rows.Close()
			return err
		}
		if !p.CanIn("node.read", zone) {
			rows.Close()
			return apierr.NotFound
		}
		seen[id] = true
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()
	if len(seen) != len(ids) {
		return apierr.NotFound
	}
	return nil
}

// DeleteLayout removes one of the caller's layouts and records the deletion in the same transaction.
func (a *API) DeleteLayout(ctx context.Context, p *identity.Principal, id string) error {
	uid, err := uuid.Parse(id)
	if err != nil {
		return apierr.NotFound
	}
	owner, err := userID(p)
	if err != nil {
		return err
	}
	tx, err := a.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var name string
	if err := tx.QueryRow(ctx, `DELETE FROM topology_layouts WHERE id=$1 AND created_by=$2 RETURNING name`, uid, owner).Scan(&name); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return apierr.NotFound
		}
		return err
	}
	if err := recordLayout(ctx, tx, p, "topology.layout.deleted", id, name, nil); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// ApplyLayout writes saved positions only to active nodes the caller may write. Missing and out-of-scope nodes are skipped.
func (a *API) ApplyLayout(ctx context.Context, p *identity.Principal, id string) (int, error) {
	uid, err := uuid.Parse(id)
	if err != nil {
		return 0, apierr.NotFound
	}
	owner, err := userID(p)
	if err != nil {
		return 0, err
	}
	tx, err := a.pool.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var name string
	var raw []byte
	if err := tx.QueryRow(ctx, `SELECT name, positions FROM topology_layouts WHERE id=$1 AND created_by=$2 FOR UPDATE`, uid, owner).Scan(&name, &raw); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return 0, apierr.NotFound
		}
		return 0, err
	}
	positions := map[string]Position{}
	if err := json.Unmarshal(raw, &positions); err != nil {
		return 0, err
	}
	ids := make([]uuid.UUID, 0, len(positions))
	byID := make(map[uuid.UUID]Position, len(positions))
	for rawID, pos := range positions {
		nodeID, err := uuid.Parse(rawID)
		if err != nil || math.IsNaN(pos.X) || math.IsInf(pos.X, 0) || math.IsNaN(pos.Y) || math.IsInf(pos.Y, 0) {
			continue
		}
		ids = append(ids, nodeID)
		byID[nodeID] = pos
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i].String() < ids[j].String() })
	changedIDs := make([]uuid.UUID, 0, len(ids))
	xs, ys := make([]float64, 0, len(ids)), make([]float64, 0, len(ids))
	if len(ids) > 0 {
		rows, err := tx.Query(ctx, `SELECT n.id, z.name, n.pos_x, n.pos_y FROM nodes n JOIN zones z ON z.id=n.zone_id WHERE n.id=ANY($1::uuid[]) AND n.archived_at IS NULL FOR UPDATE OF n`, ids)
		if err != nil {
			return 0, err
		}
		for rows.Next() {
			var nodeID uuid.UUID
			var zone string
			var currentX, currentY *float64
			if err := rows.Scan(&nodeID, &zone, &currentX, &currentY); err != nil {
				rows.Close()
				return 0, err
			}
			if !p.CanIn("node.write", zone) {
				continue
			}
			pos := byID[nodeID]
			if currentX != nil && currentY != nil && *currentX == pos.X && *currentY == pos.Y {
				continue
			}
			changedIDs = append(changedIDs, nodeID)
			xs = append(xs, pos.X)
			ys = append(ys, pos.Y)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return 0, err
		}
		rows.Close()
	}
	if len(changedIDs) > 0 {
		if _, err := tx.Exec(ctx, `UPDATE nodes n SET pos_x=v.x, pos_y=v.y FROM unnest($1::uuid[], $2::double precision[], $3::double precision[]) AS v(id,x,y) WHERE n.id=v.id`, changedIDs, xs, ys); err != nil {
			return 0, err
		}
		if err := recordLayout(ctx, tx, p, "topology.layout.applied", id, name, map[string]any{"updated_nodes": len(changedIDs)}); err != nil {
			return 0, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return 0, err
	}
	if len(changedIDs) > 0 && a.bus != nil {
		a.bus.Publish(events.Event{Type: "topology.changed", Payload: map[string]any{"layout_id": id, "updated_nodes": len(changedIDs)}})
	}
	return len(changedIDs), nil
}
