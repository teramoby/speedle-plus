package storetest

import (
	"testing"

	"github.com/teramoby/speedle-plus/api/pms"
	"github.com/teramoby/speedle-plus/pkg/cfg"
	mysqlstore "github.com/teramoby/speedle-plus/pkg/store/mysql"
)

func TestMySQLBulkSeedTimeoutIsIsolated(t *testing.T) {
	props := map[string]interface{}{
		mysqlstore.DSNKey: "fixture", mysqlstore.QueryTimeoutKey: "30s", mysqlstore.InitSchemaKey: true,
	}
	f := &MySQLFixture{Config: &cfg.StoreConfig{StoreProps: props}}
	service := &pms.Service{Policies: make([]*pms.Policy, 10_000), RolePolicies: make([]*pms.RolePolicy, 10_000)}
	initial := &pms.PolicyStore{Services: []*pms.Service{service}}
	writer := f.bulkSeedProps(initial, false)
	if writer[mysqlstore.DSNKey] != "fixture" || writer[mysqlstore.QueryTimeoutKey] != "2m" || writer[mysqlstore.InitSchemaKey] != false {
		t.Fatal("bulk seed must use a separate writer on the existing database")
	}
	if props[mysqlstore.QueryTimeoutKey] != "30s" || props[mysqlstore.InitSchemaKey] != true {
		t.Fatal("bulk seed changed the evaluator's store configuration")
	}
	if f.bulkSeedProps(initial, true) != nil {
		t.Fatal("bulk seed must honor explicit timeout overrides")
	}
	service.RolePolicies = service.RolePolicies[:9_999]
	if f.bulkSeedProps(initial, false) != nil {
		t.Fatal("ordinary fixtures must use the original store")
	}
}
