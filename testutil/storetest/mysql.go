package storetest

import (
	"context"
	"database/sql"
	"fmt"
	"maps"
	"os"
	"strings"
	"time"

	driver "github.com/go-sql-driver/mysql"
	"github.com/teramoby/speedle-plus/api/pms"
	"github.com/teramoby/speedle-plus/pkg/cfg"
	"github.com/teramoby/speedle-plus/pkg/store"
	mysqlstore "github.com/teramoby/speedle-plus/pkg/store/mysql"
	"github.com/teramoby/speedle-plus/pkg/suid"
)

// MySQLFixture owns a disposable database, never an installed policy store.
// Separate fixtures cannot overwrite each other's policies or discovery data.
type MySQLFixture struct {
	Store    *mysqlstore.Store
	Config   *cfg.StoreConfig
	admin    *sql.DB
	database string
}

func NewMySQLFixture(initial *pms.PolicyStore, overrides ...map[string]interface{}) (*MySQLFixture, error) {
	dsn := os.Getenv("SPEEDLE_MYSQL_TEST_DSN")
	if len(overrides) > 0 {
		if value, ok := overrides[0][mysqlstore.DSNKey].(string); ok {
			dsn = value
		}
	}
	configuration, err := driver.ParseDSN(dsn)
	if err != nil || dsn == "" || !strings.HasPrefix(configuration.DBName, "speedle_test") {
		return nil, fmt.Errorf("MySQL fixture requires SPEEDLE_MYSQL_TEST_DSN naming a disposable speedle_test database")
	}
	configuration.DBName = ""
	admin, err := sql.Open("mysql", configuration.FormatDSN())
	if err != nil {
		return nil, err
	}
	name := "speedle_test_" + suid.New().String()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if _, err := admin.ExecContext(ctx, "CREATE DATABASE `"+name+"` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin"); err != nil {
		admin.Close()
		return nil, err
	}
	configuration.DBName = name
	conf := &cfg.StoreConfig{StoreType: "mysql", StoreProps: map[string]interface{}{
		mysqlstore.DSNKey: configuration.FormatDSN(), mysqlstore.PollIntervalKey: "20ms", mysqlstore.QueryTimeoutKey: "30s",
	}}
	var timeoutSet bool
	if len(overrides) > 0 {
		_, timeoutSet = overrides[0][mysqlstore.QueryTimeoutKey]
		for key, value := range overrides[0] {
			if key != mysqlstore.DSNKey {
				conf.StoreProps[key] = value
			}
		}
	}
	f := &MySQLFixture{Config: conf, admin: admin, database: name}
	manager, err := store.NewStore("mysql", conf.StoreProps)
	if err != nil {
		f.Close()
		return nil, err
	}
	f.Store = manager.(*mysqlstore.Store)
	if initial != nil {
		if err := f.seed(initial, timeoutSet); err != nil {
			f.Close()
			return nil, err
		}
	}
	return f, nil
}

func (f *MySQLFixture) seed(initial *pms.PolicyStore, timeoutSet bool) error {
	props := f.bulkSeedProps(initial, timeoutSet)
	if props == nil {
		return f.Store.WritePolicyStore(initial)
	}
	writer, err := store.NewStore("mysql", props)
	if err != nil {
		return err
	}
	defer writer.(*mysqlstore.Store).Close()
	return writer.WritePolicyStore(initial)
}

func (f *MySQLFixture) bulkSeedProps(initial *pms.PolicyStore, timeoutSet bool) map[string]interface{} {
	rows := 0
	for _, service := range initial.Services {
		if service != nil {
			rows += len(service.Policies) + len(service.RolePolicies)
		}
	}
	if timeoutSet || rows < 20_000 {
		return nil
	}

	// The 10k policy/role stress fixture runs 20k INSERTs in one transaction.
	// Give only that setup write extra time. The evaluator keeps its usual store.
	props := maps.Clone(f.Config.StoreProps)
	props[mysqlstore.QueryTimeoutKey] = "2m"
	props[mysqlstore.InitSchemaKey] = false
	return props
}

func (f *MySQLFixture) Close() {
	if f.Store != nil {
		_ = f.Store.Close()
	}
	if f.admin != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		_, _ = f.admin.ExecContext(ctx, "DROP DATABASE `"+f.database+"`")
		_ = f.admin.Close()
		f.admin = nil
	}
}
