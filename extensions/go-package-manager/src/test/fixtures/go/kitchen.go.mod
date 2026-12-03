// Deprecated: use example.test/new instead.
module "example.test/kitchen/v2"

go 1.22.0

toolchain go1.24.1

godebug default=go1.21
godebug (
	panicnil=1
	asynctimerchan=0
)

require example.test/one v1.0.0
require (
	example.test/two v1.3.4-rc.1 // indirect
	example.test/three v0.0.0-20240102030405-abcdef123456 // pseudo
	"example.test/quoted" v1.2.3+incompatible
	example.test/Upper v1.0.0 // indirect; because of something
	example.test/four v1.0.0 //indirect
)

exclude example.test/bad v1.0.0
exclude (
	example.test/bad v1.1.0
)

replace example.test/one => ../one
replace example.test/two v1.3.4-rc.1 => example.test/other v1.0.0
replace (
	example.test/three => ./three
)

retract v1.0.0 // oops
retract [v1.1.0, v1.2.0]
retract (
	v1.3.0 // a
	[v1.4.0, v1.5.0] // b
)

tool example.test/one/cmd/x
tool (
	example.test/two/cmd/y
)
