module sandbox.example/app

go 1.22

require (
	github.com/google/uuid v1.3.0
	github.com/spf13/cobra v1.8.0
	golang.org/x/text v0.3.6
	gopkg.in/yaml.v2 v2.2.2
	sandbox.example/library v0.0.0-20240102030405-abcdef123456
)

require github.com/inconshreveable/mousetrap v1.1.0 // indirect

replace sandbox.example/library => ../library
