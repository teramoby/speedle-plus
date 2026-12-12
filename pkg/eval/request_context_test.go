// Licensed under the Universal Permissive License (UPL) Version 1.0 as shown at http://oss.oracle.com/licenses/upl.

package eval

import (
	"slices"
	"testing"

	"github.com/teramoby/speedle-plus/api/ads"
	"github.com/teramoby/speedle-plus/api/pms"
)

func TestRequestPrincipalsAndOptionalGlobalService(t *testing.T) {
	store := NewRuntimePolicyStore()
	store.RuntimeServices["local"] = &RuntimeService{}
	ev := &PolicyEvalImpl{RuntimePolicyStore: store}
	if _, err := ev.populateContext(&ads.RequestContext{ServiceName: "missing"}); err == nil {
		t.Fatal("missing requested service must still fail")
	}

	req := ads.RequestContext{ServiceName: "local"}
	ctx, err := ev.populateContext(&req)
	if err != nil {
		t.Fatal(err)
	}
	if ctx.GlobalService != nil || !slices.Equal(ctx.Subject.Principals, []string{"role:everyone_role", "role:anonymous_role"}) {
		t.Fatalf("unexpected anonymous context: %+v, global %p", ctx.Subject, ctx.GlobalService)
	}

	global := &RuntimeService{}
	store.RuntimeServices[pms.GlobalService] = global
	req.Subject = &ads.Subject{Principals: []*ads.Principal{
		{Type: "group", Name: "ops"},
		{Type: "user", Name: "a:b", IDD: "corp"},
		{Type: "entity", Name: "worker"},
	}}
	ctx, err = ev.populateContext(&req)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"role:everyone_role", "idd=corp:user:a:b", "user:a:b", "entity:worker", "role:authenticated_role", "group:ops"}
	if ctx.GlobalService != global || !slices.Equal(ctx.Subject.Principals, want) {
		t.Fatalf("unexpected authenticated context: %+v, global %p", ctx.Subject, ctx.GlobalService)
	}

	req.ServiceName = pms.GlobalService
	ctx, err = ev.populateContext(&req)
	if err != nil {
		t.Fatal(err)
	}
	if ctx.Service != global || ctx.GlobalService != nil {
		t.Fatal("a global request must only evaluate the global service once")
	}
}

func TestRoleRelationsAllocatedOnFirstUse(t *testing.T) {
	roles := make(map[string]*Role)
	subjects := map[string]bool{"user:alice": true}
	grants, directDenials := make(map[string]bool), make(map[string]bool)
	grant := func(principal, role string) {
		policy := &pms.RolePolicy{Principals: []string{principal}, Roles: []string{role}}
		updateRelatedRoleMapWithGrantRolePolicy(policy, roles, subjects, directDenials, grants)
	}
	grant("user:alice", "reader")
	reader := roles["reader"]
	if !reader.ParentPrincipals["user:alice"] || reader.ChildRoles != nil || reader.ParentRoles != nil ||
		reader.DeniedRoles != nil || reader.DeniedByRoles != nil || reader.DeniedByPrincipals != nil {
		t.Fatalf("direct grant should allocate only the principal set: %+v", reader)
	}

	grant("role:reader", "viewer")
	grant("role:reader", "member")
	if !reader.ChildRoles["viewer"] || !reader.ChildRoles["member"] || !roles["viewer"].ParentRoles["reader"] {
		t.Fatal("missing parent or child role after multiple grants")
	}
	deny := &pms.RolePolicy{Principals: []string{"role:viewer", "user:alice"}, Roles: []string{"member"}}
	updateRelatedRoleMapWithDenyRolePolicy(deny, roles, subjects, directDenials, grants, make(map[string]bool))
	if !roles["viewer"].DeniedRoles["member"] || !roles["member"].DeniedByRoles["viewer"] ||
		!roles["member"].DeniedByPrincipals["user:alice"] || !directDenials["member"] {
		t.Fatal("missing role or principal denial after grants")
	}
}
